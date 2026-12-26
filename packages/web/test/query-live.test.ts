/** Queries with live keys: registration while mounted, refresh, the tick a fetch asked at, and clear. */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { IDENTITY_CHANNEL, identityChanged } from "../src/identity.ts"
import {
  advanceLiveTick,
  clearQueryClients,
  type LiveQuery,
  liveQueries,
  liveTick,
  registeredAt,
  watchLiveQueries,
} from "../src/internal/live-queries.ts"
import {
  adoptClient,
  installQuerySeam,
  queryClients,
  querySeam,
} from "../src/internal/query-seam.ts"
import { createMutation, createQueryClient, queryKey } from "../src/query.ts"

function gated() {
  const resolvers: ((value: unknown) => void)[] = []
  const rejecters: ((error: unknown) => void)[] = []
  const fn = () =>
    new Promise<unknown>((resolve, reject) => {
      resolvers.push(resolve)
      rejecters.push(reject)
    })
  return {
    fn,
    calls: () => resolvers.length,
    resolve: (i: number, value: unknown) => resolvers[i]?.(value),
    reject: (i: number, error: unknown) => rejecters[i]?.(error),
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for the identity broadcast")
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const only = (): LiveQuery => {
  const [query, ...rest] = [...liveQueries()]
  if (query === undefined || rest.length > 0) throw new Error(`expected one live query`)
  return query
}

let hadWindow = false
beforeEach(() => {
  hadWindow = Reflect.has(globalThis, "window")
  if (!hadWindow) Reflect.set(globalThis, "window", globalThis)
})
afterEach(() => {
  if (!hadWindow) Reflect.deleteProperty(globalThis, "window")
  expect([...liveQueries()].length).toBe(0)
})

test("two copies of the query module share one identity-change cleanup", async () => {
  const clients = Symbol.for("nifra.web.queryClients")
  const listeners = Symbol.for("nifra.identity.listeners")
  const beforeClients = Object.getOwnPropertyDescriptor(globalThis, clients)
  const beforeListeners = Object.getOwnPropertyDescriptor(globalThis, listeners)
  const path = fileURLToPath(new URL("../src/internal/query-seam.ts", import.meta.url))
  const second: typeof import("../src/internal/query-seam.ts") = await import(`${path}?copy=second`)
  expect(second.adoptClient).not.toBe(adoptClient)
  Reflect.deleteProperty(globalThis, clients)
  Reflect.deleteProperty(globalThis, listeners)
  try {
    const calls: string[] = []
    const firstClient = createQueryClient({ now: () => 0 })
    firstClient.clear = () => {
      calls.push("first")
    }
    identityChanged()
    expect(calls).toEqual(["first"])
    calls.length = 0
    // Register the second client only through the other module copy.
    const savedWindow = Reflect.get(globalThis, "window")
    const secondClient = (() => {
      Reflect.set(globalThis, "window", undefined)
      try {
        return createQueryClient({ now: () => 0 })
      } finally {
        Reflect.set(globalThis, "window", savedWindow)
      }
    })()
    secondClient.clear = () => {
      calls.push("second")
    }
    second.adoptClient(secondClient)
    identityChanged()
    expect(calls).toEqual(["first", "second"])
  } finally {
    if (beforeClients === undefined) Reflect.deleteProperty(globalThis, clients)
    else Object.defineProperty(globalThis, clients, beforeClients)
    if (beforeListeners === undefined) Reflect.deleteProperty(globalThis, listeners)
    else Object.defineProperty(globalThis, listeners, beforeListeners)
  }
})

test("a query registers while mounted with live keys, and only then", () => {
  const c = createQueryClient({ now: () => 0 })
  const plain = c.query(["plain"], async () => 1)
  const off = plain.subscribe(() => {})
  expect([...liveQueries()].length).toBe(0)
  off()

  const handle = c.query(["post", 1], async () => 1, { live: ["post:1"] })
  expect([...liveQueries()].length).toBe(0)
  const first = handle.subscribe(() => {})
  const second = handle.subscribe(() => {})
  expect(only().keys()).toEqual(["post:1"])
  first()
  expect([...liveQueries()].length).toBe(1)
  second()
  expect([...liveQueries()].length).toBe(0)
})

test("new keys on a re-bind tell the live client; the same keys in a new array do not", () => {
  const c = createQueryClient({ now: () => 0 })
  let told = 0
  const unwatch = watchLiveQueries(() => told++)
  const off = c.query(["post", 1], async () => 1, { live: ["post:1"] }).subscribe(() => {})
  expect(told).toBe(1)
  c.query(["post", 1], async () => 1, { live: ["post:1"] })
  expect(told).toBe(1)
  // It registers again, at a later tick: a change to the new key before now never reached it.
  const first = registeredAt(only())
  c.query(["post", 1], async () => 1, { live: ["post:1", "comments:1"] })
  expect(told).toBe(3)
  expect(registeredAt(only())).toBeGreaterThan(first ?? Number.POSITIVE_INFINITY)
  expect(only().keys()).toEqual(["post:1", "comments:1"])
  // A render that names no keys drops them, and the query leaves the registry.
  c.query(["post", 1], async () => 1)
  expect([...liveQueries()].length).toBe(0)
  // A write or prefetch that names none keeps what the last render named.
  c.query(["post", 1], async () => 1, { live: ["post:1"] })
  c.setQueryData(queryKey(["post", 1]), 2)
  expect([...liveQueries()].length).toBe(1)
  off()
  unwatch()
})

test("tick is the start of the fetch in flight, else of the fetch that produced the data", async () => {
  const g = gated()
  const c = createQueryClient({ now: () => 0 })
  const handle = c.query(["k"], g.fn, { live: ["k:1"] })
  const off = handle.subscribe(() => {})
  const query = only()
  const before = liveTick()
  void handle.fetch()
  expect(query.tick()).toBe(before)
  const arrived = advanceLiveTick()
  expect(query.tick()).toBe(before)
  g.resolve(0, "a")
  await flush()
  // The data was asked for before the load arrived.
  expect(query.tick()).toBeLessThan(arrived)
  void handle.refetch()
  expect(query.tick()).toBe(arrived)
  g.resolve(1, "b")
  await flush()
  expect(query.tick()).toBe(arrived)
  // A failed fetch leaves the tick of the data still shown.
  advanceLiveTick()
  const failing = handle.refetch().catch(() => {})
  g.reject(2, new Error("down"))
  await failing
  expect(query.tick()).toBe(arrived)
  off()
})

test("refresh supersedes a fetch in flight: its old answer never publishes", async () => {
  const g = gated()
  const c = createQueryClient({ now: () => 0 })
  const handle = c.query(["k"], g.fn, { live: ["k:1"] })
  const off = handle.subscribe(() => {})
  void handle.fetch()
  only().refresh()
  expect(g.calls()).toBe(2)
  g.resolve(1, "new")
  g.resolve(0, "old")
  await flush()
  expect(handle.snapshot().data).toBe("new")
  off()
})

test("hydrated data counts as read before any live load", () => {
  const c = createQueryClient({ now: () => 0 })
  advanceLiveTick()
  c.hydrate({ queries: [{ key: ["k"], data: 1, updatedAt: 1 }] })
  const off = c.query(["k"], async () => 1, { live: ["k:1"] }).subscribe(() => {})
  expect(only().tick()).toBe(0)
  c.setQueryData(queryKey(["k"]), 2)
  expect(only().tick()).toBe(liveTick())
  off()
})

test("clear drops unmounted queries and sends mounted ones back to pending, refetching", async () => {
  const g = gated()
  const c = createQueryClient({ now: () => 0 })
  c.setQueryData(queryKey(["gone"]), "theirs")
  const handle = c.query(["shown"], g.fn)
  const seen: unknown[] = []
  const off = handle.subscribe(() => seen.push(handle.snapshot().status))
  void handle.fetch()
  g.resolve(0, "theirs")
  await flush()
  void handle.refetch()
  c.clear()
  expect(c.getQueryData(queryKey(["gone"]))).toBeUndefined()
  expect(handle.snapshot().data).toBeUndefined()
  expect(handle.snapshot().isFetching).toBe(true)
  expect(g.calls()).toBe(3)
  // The fetch begun before the clear carried the last viewer's credentials.
  g.resolve(1, "theirs again")
  g.resolve(2, "mine")
  await flush()
  expect(handle.snapshot().data).toBe("mine")
  expect(seen).toContain("pending")
  off()
})

test("clear also resets infinite queries and drops snapshots still waiting to seed", async () => {
  const pages = gated()
  const c = createQueryClient({ now: () => 0 })
  const opts = {
    initialPageParam: 0,
    getNextPageParam: (_: unknown, all: readonly unknown[]) => all.length,
  }
  const handle = c.infiniteQuery(["feed"], pages.fn, opts)
  const off = handle.subscribe(() => {})
  void handle.fetch()
  pages.resolve(0, "page-0")
  await flush()
  void handle.fetchNextPage()
  pages.resolve(1, "page-1")
  await flush()
  expect(handle.snapshot().data?.pages).toEqual(["page-0", "page-1"])
  c.hydrate({
    queries: [],
    infiniteQueries: [{ key: ["later"], data: { pages: ["x"], pageParams: [0] }, updatedAt: 1 }],
  })
  c.infiniteQuery(["unmounted"], async () => "u", opts)
  c.clear()
  expect(handle.snapshot().status).toBe("pending")
  pages.resolve(2, "mine-0")
  await flush()
  expect(handle.snapshot().data?.pages).toEqual(["mine-0"])
  expect(c.infiniteQuery(["later"], async () => "y", opts).snapshot().status).toBe("pending")
  off()
})

test("an infinite query with live keys registers while mounted and refreshes every page", async () => {
  const pages = gated()
  const c = createQueryClient({ now: () => 0 })
  const opts = {
    initialPageParam: 0,
    getNextPageParam: (_: unknown, all: readonly unknown[]) => all.length,
    live: ["feed"],
  }
  const handle = c.infiniteQuery(["feed"], pages.fn, opts)
  const off = handle.subscribe(() => {})
  void handle.fetch()
  const query = only()
  expect(query.keys()).toEqual(["feed"])
  const started = liveTick()
  expect(query.tick()).toBe(started)
  pages.resolve(0, "a")
  await flush()
  const arrived = advanceLiveTick()
  expect(query.tick()).toBeLessThan(arrived)
  query.refresh()
  expect(query.tick()).toBe(arrived)
  pages.resolve(1, "b")
  await flush()
  expect(handle.snapshot().data?.pages).toEqual(["b"])
  let told = 0
  const unwatch = watchLiveQueries(() => told++)
  c.infiniteQuery(["feed"], pages.fn, { ...opts, live: ["feed"] })
  expect(told).toBe(0)
  c.infiniteQuery(["feed"], pages.fn, { ...opts, live: ["feed", "feed:new"] })
  expect(told).toBe(2)
  c.infiniteQuery(["feed"], pages.fn, { ...opts, live: [] })
  expect([...liveQueries()].length).toBe(0)
  c.infiniteQuery(["feed"], pages.fn, opts)
  expect([...liveQueries()].length).toBe(1)
  off()
  unwatch()
})

test("a viewer switch clears every query client the page made, and no server-side one", async () => {
  const mine = createQueryClient({ now: () => 0 })
  mine.setQueryData(queryKey(["k"]), "theirs")
  Reflect.deleteProperty(globalThis, "window")
  const serverSide = createQueryClient({ now: () => 0 })
  serverSide.setQueryData(queryKey(["k"]), "request-scoped")
  Reflect.set(globalThis, "window", globalThis)
  clearQueryClients()
  expect(mine.getQueryData(queryKey(["k"]))).toBeUndefined()
  expect(serverSide.getQueryData(queryKey(["k"]))).toBe("request-scoped")
})

test("identityChanged() clears every query client the page made, and no server-side one", () => {
  const mine = createQueryClient({ now: () => 0 })
  mine.setQueryData(queryKey(["k"]), "theirs")
  Reflect.deleteProperty(globalThis, "window")
  const serverSide = createQueryClient({ now: () => 0 })
  serverSide.setQueryData(queryKey(["k"]), "request-scoped")
  Reflect.set(globalThis, "window", globalThis)
  identityChanged()
  expect(mine.getQueryData(queryKey(["k"]))).toBeUndefined()
  expect(serverSide.getQueryData(queryKey(["k"]))).toBe("request-scoped")
})

test("a remote identity broadcast clears query data and cancels a pending mutation", async () => {
  const client = createQueryClient({ now: () => 0 })
  client.setQueryData(queryKey(["profile"]), { name: "Previous visitor" })

  let resolveMutation!: (value: string) => void
  let signal: AbortSignal | undefined
  let successCalled = false
  const mutation = createMutation(
    (_variables: undefined, context) => {
      signal = context.signal
      return new Promise<string>((resolve) => {
        resolveMutation = resolve
      })
    },
    {
      onSuccess: () => {
        successCalled = true
      },
    },
  )
  const pending = mutation.mutate(undefined)
  void pending.catch(() => {})
  expect(signal?.aborted).toBe(false)

  const otherTab = new BroadcastChannel(IDENTITY_CHANNEL)
  try {
    otherTab.postMessage("changed")
    await waitFor(() => client.getQueryData(queryKey(["profile"])) === undefined)
    expect(signal?.aborted).toBe(true)

    await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
    expect(mutation.snapshot().status).toBe("idle")
    expect(successCalled).toBe(false)
    resolveMutation("late result")
  } finally {
    otherTab.close()
  }
})

// A sign-in or sign-out response rotates the document's identity epoch, in a task of its own.
const withEpoch = async (
  run: (rotate: (epoch: string) => Promise<void>) => Promise<void>,
): Promise<void> => {
  const described = Object.getOwnPropertyDescriptor(globalThis, "document")
  const cookies = { cookie: "nifra-epoch=one" }
  Object.defineProperty(globalThis, "document", { value: cookies, configurable: true })
  try {
    await run(async (epoch) => {
      await Promise.resolve()
      cookies.cookie = `nifra-epoch=${epoch}`
    })
  } finally {
    if (described === undefined) Reflect.deleteProperty(globalThis, "document")
    else Object.defineProperty(globalThis, "document", described)
  }
}

test("a cookie identity epoch change cancels a pending mutation before it publishes", async () => {
  await withEpoch(async (rotate) => {
    let resolveMutation!: (value: string) => void
    let signal: AbortSignal | undefined
    const callbacks: string[] = []
    const mutation = createMutation<string, undefined>(
      (_variables, context) => {
        signal = context.signal
        return new Promise((resolve) => {
          resolveMutation = resolve
        })
      },
      {
        onSuccess: () => {
          callbacks.push("success")
        },
        onError: () => {
          callbacks.push("error")
        },
        onSettled: () => {
          callbacks.push("settled")
        },
      },
    )

    const pending = mutation.mutate(undefined)
    await rotate("two")
    resolveMutation("previous visitor")

    await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
    expect(signal?.aborted).toBe(true)
    expect(mutation.snapshot().status).toBe("idle")
    expect(callbacks).toEqual([])
  })
})

test("starting a mutation after an identity epoch change preserves its fresh state", async () => {
  await withEpoch(async (rotate) => {
    let resolveOld!: (value: string) => void
    let resolveFresh!: (value: string) => void
    let oldSignal: AbortSignal | undefined
    const callbacks: string[] = []
    const mutation = createMutation<string, string>(
      (variables, context) => {
        if (variables === "old") {
          oldSignal = context.signal
          return new Promise((resolve) => {
            resolveOld = resolve
          })
        }
        return new Promise((resolve) => {
          resolveFresh = resolve
        })
      },
      {
        onSuccess: (_data, variables) => {
          callbacks.push(variables)
        },
      },
    )

    const oldPending = mutation.mutate("old")
    await rotate("two")
    const freshPending = mutation.mutate("fresh")

    expect(oldSignal?.aborted).toBe(true)
    expect(mutation.snapshot()).toMatchObject({ status: "pending", variables: "fresh" })
    resolveOld("stale result")
    await expect(oldPending).rejects.toMatchObject({ name: "MutationCancelledError" })
    expect(mutation.snapshot()).toMatchObject({ status: "pending", variables: "fresh" })

    resolveFresh("fresh result")
    await expect(freshPending).resolves.toBe("fresh result")
    expect(mutation.snapshot()).toMatchObject({
      status: "success",
      data: "fresh result",
      variables: "fresh",
    })
    expect(callbacks).toEqual(["fresh"])
  })
})

const firstPage = { initialPageParam: 0, getNextPageParam: () => undefined }

for (const operation of ["refetch", "fetchNextPage", "hasNextPage"] as const) {
  test(`an infinite query's ${operation} ignores pages from the previous visitor`, async () => {
    await withEpoch(async (rotate) => {
      const c = createQueryClient({ now: () => 0 })
      const params: number[] = []
      const feed = c.infiniteQuery(
        ["feed"],
        async (page: number) => {
          params.push(page)
          return page
        },
        { initialPageParam: 0, getNextPageParam: () => 1 },
      )
      await feed.fetch()
      await feed.fetchNextPage()
      params.length = 0

      await rotate("two")

      if (operation === "hasNextPage") {
        expect(feed.hasNextPage()).toBe(false)
        expect(params).toEqual([])
      } else {
        expect(await feed[operation]()).toEqual({ pages: [0], pageParams: [0] })
        expect(params).toEqual([0])
      }
    })
  })
}

test("clearing a live query drops its last successful read tick", async () => {
  const c = createQueryClient({ now: () => 0 })
  const query = c.query(["me"], async () => "Ada", { live: ["visitor"] })
  const stop = query.subscribe(() => {})
  try {
    advanceLiveTick()
    await query.fetch()
    expect(only().tick()).toBeGreaterThan(0)
  } finally {
    stop()
  }

  c.clear()
  const listen = query.subscribe(() => {})
  try {
    expect(only().tick()).toBe(0)
    expect(query.snapshot().data).toBeUndefined()
  } finally {
    listen()
  }
})

test("subscribing to an evicted infinite handle after an epoch change registers an unread query", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0, max: 1 })
    const old = c.infiniteQuery(["old"], async () => "old", { ...firstPage, live: ["viewer"] })
    advanceLiveTick()
    await old.fetch()
    c.infiniteQuery(["other"], async () => "other", firstPage)
    c.infiniteQuery(["third"], async () => "third", firstPage)
    await rotate("two")

    const stop = old.subscribe(() => {})
    try {
      expect(only().tick()).toBe(0)
      expect(old.snapshot().data).toBeUndefined()
    } finally {
      stop()
    }
  })
})

test("a cleared query starts a new request while the previous request is in flight", async () => {
  const c = createQueryClient({ now: () => 0 })
  let resolveOld: (value: string) => void = () => {}
  const previous = new Promise<string>((resolve) => {
    resolveOld = resolve
  })
  let oldCalls = 0
  const query = c.query(["me"], () =>
    ++oldCalls === 1 ? previous : Promise.resolve("old fetcher"),
  )
  const old = query.fetch()
  c.clear()
  c.invalidateQueries(["me"])
  c.query(["me"], async () => "new")
  const fresh = query.fetch()

  expect(fresh).not.toBe(old)
  expect(await fresh).toBe("new")
  resolveOld("old")
  expect(await old).toBe("new")
  expect(query.snapshot().data).toBe("new")
})

test("a new identity epoch drops a client's data on its next read, and mounted queries refetch after it", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0 })
    let who = "first"
    const one = c.query(["me"], async () => who)
    const feed = c.infiniteQuery(["feed"], async () => who, firstPage)
    await Promise.all([one.fetch(), feed.fetch()])
    c.hydrate({
      queries: [],
      infiniteQueries: [
        { key: ["seeded"], data: { pages: ["first"], pageParams: [0] }, updatedAt: 0 },
      ],
    })
    let told = 0
    const offs = [one.subscribe(() => told++), feed.subscribe(() => told++)]
    who = "second"
    await rotate("two")
    // Read while a component renders: its subscribers hear once the render is over.
    expect(c.getQueryData(queryKey(["me"]))).toBeUndefined()
    expect([one.snapshot().status, feed.snapshot().status, told]).toEqual(["pending", "pending", 0])
    expect(c.infiniteQuery(["seeded"], async () => who, firstPage).snapshot().status).toBe(
      "pending",
    )
    await flush()
    expect(told).toBeGreaterThan(0)
    expect([one.snapshot().data, feed.snapshot().data?.pages]).toEqual(["second", ["second"]])
    for (const off of offs) off()
  })
})

test("a fetch in flight when the epoch changes never publishes", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0 })
    const g = gated()
    const handle = c.query(["me"], g.fn)
    const off = handle.subscribe(() => {})
    void handle.fetch()
    await rotate("two")
    c.query(["me"], g.fn)
    g.resolve(0, "first")
    await flush()
    expect(handle.snapshot().data).toBeUndefined()
    g.resolve(1, "second")
    await flush()
    expect(handle.snapshot().data).toBe("second")
    off()
  })
})

test("a held handle's read after a new epoch shows the fetch it starts, which the mounted refetch joins", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0, staleTime: Number.POSITIVE_INFINITY })
    const g = gated()
    const one = c.query(["me"], g.fn)
    const feed = c.infiniteQuery(["feed"], g.fn, firstPage)
    const offs = [one.subscribe(() => {}), feed.subscribe(() => {})]
    void one.fetch()
    void feed.fetch()
    g.resolve(0, "first")
    g.resolve(1, "first")
    await flush()
    await rotate("two")
    void one.fetch()
    void feed.fetch()
    await flush()
    expect([one.snapshot(), feed.snapshot()].map((s) => [s.status, s.isFetching])).toEqual([
      ["pending", true],
      ["pending", true],
    ])
    expect(g.calls()).toBe(4)
    g.resolve(2, "second")
    g.resolve(3, "second")
    await flush()
    expect([one.snapshot().data, feed.snapshot().data?.pages]).toEqual(["second", ["second"]])
    for (const off of offs) off()
  })
})

test("a new epoch while a change's reloads run loads them again, three rounds, and one after that is theirs", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0 })
    const g = gated()
    const pages = gated()
    const one = c.query(["me"], g.fn)
    const feed = c.infiniteQuery(["feed"], pages.fn, firstPage)
    const offs = [one.subscribe(() => {}), feed.subscribe(() => {})]
    void one.fetch()
    void feed.fetch()
    g.resolve(0, "first")
    pages.resolve(0, "first")
    await flush()
    await rotate("1")
    one.snapshot()
    await flush()
    expect([g.calls(), pages.calls()]).toEqual([2, 2])
    // Another tab's sign-in lands while each round runs: what it asked for is never shown.
    for (let round = 2; round <= 3; round++) {
      await rotate(String(round))
      g.resolve(round - 1, "stale")
      pages.resolve(round - 1, "stale")
      await flush()
      expect([g.calls(), pages.calls(), one.snapshot().status, feed.snapshot().status]).toEqual([
        round + 1,
        round + 1,
        "pending",
        "pending",
      ])
    }
    // A fourth looks like a server that rotates on every response, so the last round publishes.
    await rotate("4")
    g.resolve(3, "third")
    pages.resolve(3, "third")
    await flush()
    expect([one.snapshot().data, feed.snapshot().data?.pages, g.calls(), pages.calls()]).toEqual([
      "third",
      ["third"],
      4,
      4,
    ])

    // Once those reloads settle, a later visitor change starts a new pair instead of being
    // mistaken for the epoch already covered by the in-flight reloads.
    await rotate("5")
    one.snapshot()
    feed.snapshot()
    await flush()
    expect([g.calls(), pages.calls()]).toEqual([5, 5])
    g.resolve(4, "fourth")
    pages.resolve(4, "fourth")
    await flush()
    expect([one.snapshot().data, feed.snapshot().data?.pages]).toEqual(["fourth", ["fourth"]])
    for (const off of offs) off()
  })
})

test("a handle kept past its last subscriber reads nothing of the previous visitor", async () => {
  const c = createQueryClient({ now: () => 0, staleTime: Number.POSITIVE_INFINITY })
  let who = "first"
  const held = c.query(["me"], async () => who)
  await held.fetch()
  c.clear()
  who = "second"
  expect(held.snapshot().status).toBe("pending")
  expect(await held.fetch()).toBe("second")
})

test("the registry lets go of query clients the page dropped", async () => {
  for (let i = 0; i < 40; i++) createQueryClient({ now: () => 0 }).setQueryData(queryKey(["k"]), i)
  // A WeakRef holds its target until the job that made it ends.
  await new Promise((resolve) => setImmediate(resolve))
  Bun.gc(true)
  const kept = createQueryClient({ now: () => 0 })
  expect([...queryClients()].filter((ref) => ref.deref() === undefined)).toEqual([])
  kept.setQueryData(queryKey(["k"]), 1)
  clearQueryClients()
  expect(kept.getQueryData(queryKey(["k"]))).toBeUndefined()
})

test("a refetch that fails after clear is let go: the query shows the error", async () => {
  const g = gated()
  const pages = gated()
  const c = createQueryClient({ now: () => 0 })
  const handle = c.query(["k"], g.fn)
  const feed = c.infiniteQuery(["feed"], pages.fn, {
    initialPageParam: 0,
    getNextPageParam: () => undefined,
  })
  const offPlain = handle.subscribe(() => {})
  const offFeed = feed.subscribe(() => {})
  c.clear()
  g.reject(0, new Error("down"))
  pages.reject(0, new Error("down"))
  await flush()
  expect(handle.snapshot().status).toBe("error")
  expect(feed.snapshot().status).toBe("error")
  offPlain()
  offFeed()
})

test("a fetch a visitor change catches answers with what the reload the change started showed", async () => {
  const g = gated()
  const pages = gated()
  const c = createQueryClient({ now: () => 0 })
  const handle = c.query(["k"], g.fn)
  const feed = c.infiniteQuery(["feed"], pages.fn, firstPage)
  const offs = [handle.subscribe(() => {}), feed.subscribe(() => {})]
  const caught = handle.fetch()
  const caughtFeed = feed.fetch()
  c.clear()
  g.resolve(1, "mine")
  pages.resolve(1, "mine")
  await flush()
  g.resolve(0, "theirs")
  pages.resolve(0, "theirs")
  expect(await caught).toBe("mine")
  expect((await caughtFeed).pages).toEqual(["mine"])
  expect([g.calls(), pages.calls()]).toEqual([2, 2])
  for (const off of offs) off()
})

test("a fetch a visitor change catches rejects with a later load's failure for the new visitor", async () => {
  const g = gated()
  const pages = gated()
  const c = createQueryClient({ now: () => 0 })
  const handle = c.query(["k"], g.fn)
  const feed = c.infiniteQuery(["feed"], pages.fn, firstPage)
  const offs = [handle.subscribe(() => {}), feed.subscribe(() => {})]
  const caught = handle.fetch().then(
    () => undefined,
    (error: unknown) => error,
  )
  const caughtFeed = feed.fetch().then(
    () => undefined,
    (error: unknown) => error,
  )
  c.clear()
  g.resolve(1, "mine")
  pages.resolve(1, "mine")
  await flush()
  void handle.refetch().catch(() => {})
  void feed.refetch().catch(() => {})
  const down = new Error("down")
  g.reject(2, down)
  pages.reject(2, down)
  await flush()
  g.resolve(0, "theirs")
  pages.resolve(0, "theirs")
  expect(await caught).toBe(down)
  expect(await caughtFeed).toBe(down)
  expect([handle.snapshot().error, feed.snapshot().error]).toEqual([down, down])
  expect([g.calls(), pages.calls()]).toEqual([3, 3])
  for (const off of offs) off()
})

test("an infinite fetch a change catches with no reload under way loads again, on a handle the cache let go of too", async () => {
  let t = 0
  const kept = gated()
  const gone = gated()
  const c = createQueryClient({ now: () => t, gcTime: 10 })
  const keptFeed = c.infiniteQuery(["kept"], kept.fn, firstPage)
  const goneFeed = c.infiniteQuery(["gone"], gone.fn, firstPage)
  goneFeed.subscribe(() => {})()
  const caughtKept = keptFeed.fetch()
  const caughtGone = goneFeed.fetch()
  t = 20
  expect(c.infiniteQuery(["gone"], gone.fn, firstPage)).not.toBe(goneFeed)
  c.clear()
  kept.resolve(0, "theirs")
  gone.resolve(0, "theirs")
  await flush()
  kept.resolve(1, "mine")
  gone.resolve(1, "mine")
  expect((await caughtKept).pages).toEqual(["mine"])
  expect((await caughtGone).pages).toEqual(["mine"])
  expect(goneFeed.snapshot().data?.pages).toEqual(["mine"])
})

/** Run `body` as a page does before its live client has loaded: no seam installed yet. */
async function beforeLiveClient(body: () => void | Promise<void>): Promise<void> {
  const seam = querySeam()
  if (seam === undefined) throw new Error("the live client's seam is not installed")
  Reflect.deleteProperty(globalThis, Symbol.for("nifra.web.querySeam"))
  try {
    await body()
  } finally {
    installQuerySeam(seam)
  }
}

test("clients the page made before its live client loaded, and never used again, are cleared too", async () => {
  const early: ReturnType<typeof createQueryClient>[] = []
  await beforeLiveClient(() => {
    for (const viewer of ["viewer-1's", "viewer-1's other"]) {
      const client = createQueryClient({ now: () => 0 })
      client.setQueryData(queryKey(["account"]), viewer)
      early.push(client)
    }
  })
  clearQueryClients()
  expect(early.map((client) => client.getQueryData(queryKey(["account"])))).toEqual([
    undefined,
    undefined,
  ])
})

test("a server-side client made before the live client loaded is never held", async () => {
  let serverSide: ReturnType<typeof createQueryClient> | undefined
  await beforeLiveClient(() => {
    Reflect.deleteProperty(globalThis, "window")
    try {
      serverSide = createQueryClient({ now: () => 0 })
      serverSide.setQueryData(queryKey(["k"]), "request-scoped")
    } finally {
      Reflect.set(globalThis, "window", globalThis)
    }
  })
  clearQueryClients()
  expect(serverSide?.getQueryData(queryKey(["k"]))).toBe("request-scoped")
})

test("installQuerySeam preserves the first seam installed on the page", () => {
  const first = querySeam()
  expect(first).toBeDefined()
  installQuerySeam({ tick: () => 999_999, track: () => {} })
  expect(querySeam()).toBe(first)
})

test("a page with nothing mounted drops its data at every new epoch, past the round cap", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0 })
    for (const visitor of ["1", "2", "3", "4", "5"]) {
      c.setQueryData(queryKey(["me"]), visitor)
      await rotate(visitor)
      expect(c.getQueryData(queryKey(["me"]))).toBeUndefined()
    }
  })
})

// Three changes, each landing on the reload of the one before, then every reload settles.
const spendRounds = async (
  rotate: (epoch: string) => Promise<void>,
  g: ReturnType<typeof gated>,
  read: () => unknown,
) => {
  g.resolve(0, "first")
  await flush()
  await rotate("1")
  read()
  await flush()
  for (let round = 2; round <= 3; round++) {
    await rotate(String(round))
    g.resolve(round - 1, "stale")
    await flush()
  }
  g.resolve(3, "third")
  await flush()
}

for (const kind of ["query", "infinite query"] as const) {
  test(`after the last round, a ${kind} reload that a clear() starts still hears a new epoch`, async () => {
    await withEpoch(async (rotate) => {
      const c = createQueryClient({ now: () => 0 })
      const make = (key: string, g: ReturnType<typeof gated>) =>
        kind === "query" ? c.query([key], g.fn) : c.infiniteQuery([key], g.fn, firstPage)
      const g = gated()
      const mounted = make("me", g)
      const off = mounted.subscribe(() => {})
      void mounted.fetch()
      await spendRounds(rotate, g, () => mounted.snapshot())
      expect(g.calls()).toBe(4)
      off()

      // Nothing mounted loads this one again but its own call, once the clear() leaves it behind.
      const later = gated()
      const held = make("other", later)
      void held.fetch()
      c.clear()
      later.resolve(0, "earlier")
      await flush()
      expect(later.calls()).toBe(2)
      await rotate("4")
      later.resolve(1, "theirs")
      await flush()
      expect([held.snapshot().data, later.calls()]).toEqual([undefined, 3])
    })
  })
}

test("a reload that lands while another still runs does not start the rounds over", async () => {
  await withEpoch(async (rotate) => {
    const c = createQueryClient({ now: () => 0 })
    const a = gated()
    const b = gated()
    const one = c.infiniteQuery(["a"], a.fn, firstPage)
    const two = c.infiniteQuery(["b"], b.fn, firstPage)
    const offs = [one.subscribe(() => {}), two.subscribe(() => {})]
    void one.fetch()
    void two.fetch()
    a.resolve(0, "first")
    b.resolve(0, "first")
    await flush()
    await rotate("1")
    one.snapshot()
    await flush()
    for (let round = 2; round <= 3; round++) {
      a.resolve(round - 1, "landed")
      await flush()
      await rotate(String(round))
      b.resolve(round - 1, "stale")
      await flush()
    }
    await rotate("4")
    a.resolve(3, "third")
    b.resolve(3, "third")
    await flush()
    expect([a.calls(), b.calls()]).toEqual([4, 4])
    expect([one.snapshot().data?.pages, two.snapshot().data?.pages]).toEqual([["third"], ["third"]])
    for (const off of offs) off()
  })
})

test("a render that finds a new epoch aborts the mutation in flight once it is over", async () => {
  await withEpoch(async (rotate) => {
    let signal: AbortSignal | undefined
    const mutation = createMutation<string, undefined>((_variables, context) => {
      signal = context.signal
      return new Promise<string>(() => {})
    })
    const outcome = mutation.mutate(undefined).catch((error: Error) => error.name)
    await flush()
    await rotate("two")
    expect([mutation.snapshot().status, signal?.aborted]).toEqual(["idle", false])
    await flush()
    expect(signal?.aborted).toBe(true)
    expect(await outcome).toBe("MutationCancelledError")
  })
})

test("a mutation stops listening for sign-ins once its last subscriber leaves", () => {
  const listening = (): number =>
    Reflect.get(globalThis, Symbol.for("nifra.identity.listeners"))?.size ?? 0
  const mutation = createMutation<string, undefined>(async () => "done")
  const before = listening()
  const off = mutation.subscribe(() => {})
  expect(listening()).toBe(before + 1)
  off()
  expect(listening()).toBe(before)
})

test("a value written after a change is there for a handle made before it", () => {
  const c = createQueryClient({ now: () => 0 })
  const held = c.query(["me"], async () => "fetched")
  c.clear()
  c.setQueryData(queryKey(["me"]), "written")
  expect(held.snapshot().data).toBe("written")
})

test("a load still in flight across an invalidation and a write publishes nothing", async () => {
  const c = createQueryClient({ now: () => 0 })
  const g = gated()
  const handle = c.query(["me"], g.fn)
  const call = handle.fetch()
  c.invalidateQueries(["me"])
  c.setQueryData(queryKey(["me"]), "written")
  g.resolve(0, "older")
  await call
  expect(handle.snapshot().data).toBe("written")
})

test("a fetch after a change and two invalidations does not join the load from before them", () => {
  const c = createQueryClient({ now: () => 0 })
  const g = gated()
  const handle = c.query(["me"], g.fn)
  void handle.fetch()
  c.clear()
  handle.snapshot()
  c.invalidateQueries(["me"])
  c.invalidateQueries(["me"])
  void handle.fetch()
  expect(g.calls()).toBe(2)
})

test("a page loaded before an invalidation does not replace the one loaded after it", async () => {
  const c = createQueryClient({ now: () => 0 })
  const g = gated()
  const feed = c.infiniteQuery(["feed"], g.fn, firstPage)
  const older = feed.fetch()
  c.invalidateQueries(["feed"])
  const newer = feed.fetch()
  g.resolve(1, "newer")
  await newer
  g.resolve(0, "older")
  await older
  expect(feed.snapshot().data?.pages).toEqual(["newer"])
})

test("a paged load from before two clears leaves a later load in its slot", async () => {
  const c = createQueryClient({ now: () => 0 })
  const g = gated()
  const feed = c.infiniteQuery(["feed"], g.fn, firstPage)
  const older = feed.fetch()
  c.clear()
  c.clear()
  let next: Promise<unknown> | undefined
  // Registered before `older` waits on this load, so `next` starts before `older` cleans up.
  void feed.fetch().then(() => {
    next = feed.refetch()
  })
  g.resolve(0, "older")
  await flush()
  g.resolve(1, "newer")
  await older
  expect<unknown>(feed.refetch()).toBe(next)
})

test("a paged query's listener hears nothing once it unsubscribes", () => {
  const c = createQueryClient({ now: () => 0 })
  const g = gated()
  const feed = c.infiniteQuery(["feed"], g.fn, firstPage)
  let heard = 0
  feed.subscribe(() => heard++)()
  void feed.fetch()
  expect(heard).toBe(0)
})
