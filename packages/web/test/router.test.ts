import { describe, expect, jest, setSystemTime, spyOn, test } from "bun:test"
import { rawHref } from "../src/href.ts"
import { IDENTITY_CHANNEL, identityChanged } from "../src/identity.ts"
import {
  createClientRouter,
  createMatcher,
  type RouterState,
  type Submission,
} from "../src/index.ts"
import { setPresenter } from "../src/internal/present.ts"
import { parseRouteSlots, setRouteSlot, withRouteSlots } from "../src/route-slots.ts"
import { redirectOf } from "../src/router.ts"

describe("createMatcher", () => {
  const match = createMatcher([
    { routeId: "index", pattern: "/" },
    { routeId: "about", pattern: "/about" },
    { routeId: "user", pattern: "/users/:id" },
    { routeId: "post", pattern: "/blog/:year/:slug" },
  ])

  test("matches a static route and the index", () => {
    expect(match("/about")).toEqual({ routeId: "about", params: {} })
    expect(match("/")).toEqual({ routeId: "index", params: {} })
  })
  test("static routes beat params regardless of manifest order, matching core", () => {
    const ordered = createMatcher([
      { routeId: "user", pattern: "/users/:id" },
      { routeId: "new-user", pattern: "/users/new" },
    ])
    expect(ordered("/users/new")).toEqual({ routeId: "new-user", params: {} })
  })
  test("extracts single + multiple params", () => {
    expect(match("/users/7")).toEqual({ routeId: "user", params: { id: "7" } })
    expect(match("/blog/2026/hello")).toEqual({
      routeId: "post",
      params: { year: "2026", slug: "hello" },
    })
  })
  test("a route named with spaces or non-ASCII matches the path a browser requests", () => {
    const named = createMatcher([
      { routeId: "cafe", pattern: "/café" },
      { routeId: "space", pattern: "/a b" },
      { routeId: "uber", pattern: "/über/:id" },
      // Decomposed, as some file systems store a name: the browser requests the composed form.
      { routeId: "nfd", pattern: "/re\u0301sume\u0301" },
    ])
    expect(named(new URL("http://x/café").pathname)).toEqual({ routeId: "cafe", params: {} })
    expect(named(new URL("http://x/a b").pathname)).toEqual({ routeId: "space", params: {} })
    expect(named(new URL("http://x/über/7").pathname)).toEqual({
      routeId: "uber",
      params: { id: "7" },
    })
    expect(named(new URL("http://x/résumé").pathname)).toEqual({ routeId: "nfd", params: {} })
  })
  test("decodes percent-encoded params", () => {
    expect(match("/users/a%20b")).toEqual({ routeId: "user", params: { id: "a b" } })
  })
  test("returns null instead of throwing for malformed encoded params", () => {
    expect(match("/users/%")).toBeNull()
  })
  test("returns null for a path without a leading slash", () => {
    expect(match("")).toBeNull()
    expect(match("about")).toBeNull()
    expect(match("users/7")).toBeNull()
  })
  test("ignores the query string and matches the server's strict trailing-slash rule", () => {
    expect(match("/users/7?tab=info")).toEqual({ routeId: "user", params: { id: "7" } })
    expect(match("/users/7/")).toBeNull()
  })
  test("returns null for unmatched paths (incl. an extra segment past a :param)", () => {
    expect(match("/nope/extra/deep")).toBeNull()
    expect(match("/users/7/edit")).toBeNull() // :id is a single segment
  })

  test("matches a catch-all (*slug), capturing the rest of the path (slashes included)", () => {
    const m = createMatcher([{ routeId: "files", pattern: "/files/*path" }])
    expect(m("/files/a/b/c.txt")).toEqual({ routeId: "files", params: { path: "a/b/c.txt" } })
    expect(m("/files/one")).toEqual({ routeId: "files", params: { path: "one" } })
    expect(m("/files")).toBeNull() // a catch-all needs at least one segment
    expect(m("/files/a%20b")).toEqual({ routeId: "files", params: { path: "a b" } }) // decoded
  })

  test("a bare * catch-all uses the '*' key", () => {
    const m = createMatcher([{ routeId: "all", pattern: "/x/*" }])
    expect(m("/x/a/b")).toEqual({ routeId: "all", params: { "*": "a/b" } })
  })
})

test("mixed-route precedence matches the core router regardless of manifest order", () => {
  for (const routes of [
    [
      { routeId: "prefix", pattern: "/bar.:value" },
      { routeId: "suffix", pattern: "/:value.foo" },
    ],
    [
      { routeId: "suffix", pattern: "/:value.foo" },
      { routeId: "prefix", pattern: "/bar.:value" },
    ],
  ]) {
    const ordered = createMatcher(routes)
    expect(ordered("/bar.foo")).toEqual({ routeId: "prefix", params: { value: "foo" } })
  }
})

describe("createClientRouter", () => {
  const patterns = [
    { routeId: "index", pattern: "/" },
    { routeId: "user", pattern: "/users/:id" },
  ]
  const initial: RouterState = {
    routeId: "index",
    params: {},
    path: "/",
    data: null,
    pending: false,
  }

  test("snapshot starts at initial (stable ref); navigate publishes the matched state", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => ({ id: m.params.id }),
    })
    expect(r.snapshot()).toBe(initial) // stable reference (lets useSyncExternalStore bail)
    let notified = 0
    r.subscribe(() => {
      notified++
    })
    await r.navigate("/users/7")
    expect(notified).toBeGreaterThanOrEqual(1)
    expect(r.snapshot()).toEqual({
      routeId: "user",
      params: { id: "7" },
      path: "/users/7",
      data: { id: "7" },
      actionData: undefined,
      pending: false,
    })
  })

  test("navigate toggles pending true → false around the fetch", async () => {
    const seen: boolean[] = []
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    r.subscribe(() => seen.push(r.snapshot().pending))
    await r.navigate("/users/1")
    expect(seen).toEqual([true, false])
  })

  test("a normal navigation omits absent boundaries from its published state", async () => {
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({ loaded: true }) })
    await r.navigate("/users/1")
    expect(Object.hasOwn(r.snapshot(), "boundaries")).toBe(false)
  })

  test("a query-only navigation without route slots still reloads the route", async () => {
    let loads = 0
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "1" },
        path: "/users/1?tab=old",
        data: { loaded: 0 },
        pending: false,
      },
      fetchData: async () => ({ loaded: ++loads }),
    })
    await r.navigate("/users/1?tab=new")
    expect(loads).toBe(1)
    expect(r.snapshot().data).toEqual({ loaded: 1 })
  })

  test("slot-only navigation preserves siblings and skips the page loader", async () => {
    const slotPatterns = [
      { routeId: "dashboard", pattern: "/dashboard" },
      { routeId: "user", pattern: "/users/:id" },
      { routeId: "activity", pattern: "/activity" },
    ]
    const initial: RouterState = {
      routeId: "dashboard",
      params: {},
      path: "/dashboard?tab=overview",
      data: { dashboard: true },
      pending: false,
    }
    let pageLoads = 0
    const loadedModules: string[] = []
    const router = createClientRouter({
      patterns: slotPatterns,
      initial,
      loadModule: async (routeId, path) => {
        loadedModules.push(`${routeId}:${path}`)
      },
      routeHooks: {
        dashboard: { routeSlots: { inspector: ["/users/:id"], activity: ["/activity"] } },
      },
      fetchData: async () => {
        pageLoads++
        return { dashboard: true }
      },
    })
    const heard: RouterState[] = []
    router.subscribe(() => heard.push(router.snapshot()))
    expect(router.routeSlotsFor("dashboard")).toEqual({
      inspector: ["/users/:id"],
      activity: ["/activity"],
    })
    await router.loadModule("user", "/users/7")
    expect(loadedModules).toEqual(["user:/users/7"])

    const opened = withRouteSlots(initial.path, {
      inspector: "/users/7",
      activity: "/activity",
    })
    await router.navigate(opened)
    expect(router.snapshot().path).toBe(opened)
    expect(router.snapshot().data).toBe(initial.data)
    expect(router.snapshot()).toMatchObject({ pending: false, pendingPath: undefined })
    expect(heard.map((state) => state.path)).toEqual([opened])
    expect(pageLoads).toBe(0)

    const changed = setRouteSlot(opened, "inspector", "/users/8")
    await router.navigate(changed)
    expect(parseRouteSlots(router.snapshot().path)).toEqual({
      activity: "/activity",
      inspector: "/users/8",
    })
    expect(router.snapshot()).toMatchObject({ pending: false, pendingPath: undefined })
    expect(heard.map((state) => state.path)).toEqual([opened, changed])
    expect(pageLoads).toBe(0)

    const closed = setRouteSlot(changed, "inspector", null)
    await router.navigate(closed)
    expect(parseRouteSlots(router.snapshot().path)).toEqual({ activity: "/activity" })
    expect(pageLoads).toBe(0)

    await expect(
      router.navigate(rawHref("/dashboard?tab=changed&slot.unknown=%2Fusers%2F7")),
    ).rejects.toMatchObject({ code: "unknown_slot" })
    await expect(
      router.navigate(rawHref("/dashboard?tab=changed&slot.inspector=%2Fnot-a-route")),
    ).rejects.toMatchObject({ code: "unknown_route" })
    expect(router.snapshot().path).toBe(closed)
    expect(pageLoads).toBe(0)

    await router.navigate("/users/9")
    expect(router.snapshot()).toMatchObject({ routeId: "user", path: "/users/9" })
    expect(pageLoads).toBe(1)
  })

  test("route slot query values are removed from page data requests", async () => {
    const requested: string[] = []
    const target = withRouteSlots("/dashboard?tab=activity", { inspector: "/users/7" })
    const router = createClientRouter({
      patterns: [
        { routeId: "dashboard", pattern: "/dashboard" },
        { routeId: "user", pattern: "/users/:id" },
      ],
      initial: {
        routeId: "dashboard",
        params: {},
        path: "/dashboard?tab=overview",
        data: null,
        pending: false,
      },
      routeHooks: { dashboard: { routeSlots: { inspector: ["/users/:id"] } } },
      fetchData: async (path) => {
        requested.push(path)
        return { dashboard: true }
      },
    })
    await router.navigate(target)
    expect(requested).toEqual(["/dashboard?tab=activity"])
    expect(router.snapshot().path).toBe(target)
  })

  test("navigate publishes the target as pendingPath while in flight, cleared when settled", async () => {
    const seen: Array<string | undefined> = []
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    r.subscribe(() => seen.push(r.snapshot().pendingPath))
    await r.navigate("/users/9")
    expect(seen).toEqual(["/users/9", undefined]) // set on start, cleared on the settle publish
  })

  test("an unmatched navigate is a no-op (no notify, state unchanged)", async () => {
    let notified = 0
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    r.subscribe(() => {
      notified++
    })
    await r.navigate("/totally/unknown")
    expect(notified).toBe(0)
    expect(r.snapshot()).toBe(initial)
  })

  test("overlapping navigations apply only the latest result (race-token)", async () => {
    const delays: Record<string, number> = { "1": 30, "2": 1 } // user/1 slow, user/2 fast
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: (_p, m) =>
        new Promise((res) =>
          setTimeout(() => res({ id: m.params.id }), delays[m.params.id ?? ""] ?? 0),
        ),
    })
    await Promise.all([r.navigate("/users/1"), r.navigate("/users/2")])
    expect(r.snapshot()).toEqual({
      routeId: "user",
      params: { id: "2" },
      path: "/users/2",
      data: { id: "2" },
      actionData: undefined,
      pending: false,
    })
  })

  test("a server-loader route starts its data request while its module is still loading", async () => {
    const module = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const data = Promise.withResolvers<void>()
    const r = createClientRouter({
      patterns,
      initial,
      serverLoaderRoutes: ["user"],
      fetchData: async (_path, match) => {
        started.resolve()
        await data.promise
        return { id: match.params.id }
      },
      loadModule: () => module.promise,
    })
    const navigation = r.navigate("/users/7")
    await started.promise
    expect(r.snapshot().routeId).toBe("index")
    data.resolve()
    module.resolve()
    await navigation
    expect(r.snapshot().data).toEqual({ id: "7" })
  })

  test("a click can consume an eligible prefetch that is still waiting", async () => {
    const started = Promise.withResolvers<void>()
    const payload = Promise.withResolvers<void>()
    const purposes: (string | undefined)[] = []
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_path, match, _signal, _navigation, purpose) => {
        purposes.push(purpose)
        started.resolve()
        await payload.promise
        return { id: match.params.id }
      },
    })
    const warming = r.prefetch("/users/7")
    await started.promise
    const navigation = r.navigate("/users/7")
    payload.resolve()
    await Promise.all([warming, navigation])
    expect(purposes).toEqual(["prefetch"])
    expect(r.snapshot().data).toEqual({ id: "7" })
  })

  test("a click keeps waiting on a slow prefetch instead of asking again", async () => {
    const payload = Promise.withResolvers<void>()
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_path, match) => {
        fetches++
        await payload.promise
        return { id: match.params.id }
      },
    })
    jest.useFakeTimers()
    try {
      const warming = r.prefetch("/users/7")
      const navigation = r.navigate("/users/7")
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      jest.advanceTimersByTime(2_999)
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      expect(fetches).toBe(1)
      payload.resolve()
      await Promise.all([warming, navigation])
    } finally {
      jest.useRealTimers()
    }
    expect(r.snapshot().data).toEqual({ id: "7" })
  })

  for (const first of ["the new request", "the prefetch"] as const) {
    test(`one click gets past a stalled prefetch; ${first} answering first wins`, async () => {
      const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
      const signals: (AbortSignal | undefined)[] = []
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_path, _match, signal) => {
          const call = signals.push(signal) - 1
          await answers[call]?.promise
          return { call }
        },
      })
      const turns = async () => {
        for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      }
      jest.useFakeTimers()
      try {
        void r.prefetch("/users/7")
        const navigation = r.navigate("/users/7")
        await turns()
        jest.advanceTimersByTime(3_000)
        await turns()
        expect(signals.length).toBe(2)
        const winner = first === "the prefetch" ? 0 : 1
        answers[winner]?.resolve()
        await navigation
        expect(r.snapshot().data).toEqual({ call: winner })
        // The request that lost is cancelled; a prefetch has no signal to cancel.
        expect(signals[1]?.aborted).toBe(first === "the prefetch")
      } finally {
        jest.useRealTimers()
        for (const answer of answers) answer.resolve()
      }
    }, 1000)
  }

  test("asking again does not wait on the prefetch the first click gave up on", async () => {
    const hung = Promise.withResolvers<void>()
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_path, match) => {
        if (++fetches === 1) await hung.promise
        return { id: match.params.id }
      },
    })
    void r.prefetch("/users/7")
    const first = r.navigate("/users/7")
    for (let turn = 0; turn < 20; turn++) await Promise.resolve()
    await Promise.all([first, r.navigate("/users/7")])
    expect(fetches).toBe(2)
    expect(r.snapshot().data).toEqual({ id: "7" })
    hung.resolve()
  }, 1000)

  test("soft navigation reuses the target loader in an intercept boundary", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_path, target) => ({ authorizedId: target.params.id }),
      routeHooks: {
        index: {
          boundaries: [{ name: "userModal", mode: { intercept: "/users/:id" } }],
        },
      },
    })

    await r.navigate("/users/7")
    expect(r.snapshot()).toMatchObject({
      routeId: "index", // the underlying page remains mounted
      path: "/users/7",
      data: null,
      boundaries: {
        userModal: {
          name: "userModal",
          status: "ready",
          data: { authorizedId: "7" },
        },
      },
    })
  })

  test("clientLoader runs after the server loader and memoizes serverLoader()", async () => {
    let serverLoads = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        serverLoads++
        return { fromServer: true }
      },
      routeHooks: {
        user: {
          clientLoader: async ({ serverLoader, params }) => ({
            params,
            first: await serverLoader(),
            second: await serverLoader(),
          }),
        },
      },
    })

    await r.navigate("/users/7")
    expect(serverLoads).toBe(1)
    expect(r.snapshot().data).toEqual({
      params: { id: "7" },
      first: { fromServer: true },
      second: { fromServer: true },
    })
  })

  test("hydrate runs clientLoader once over the SSR data without refetching", async () => {
    let hookRuns = 0
    const r = createClientRouter({
      patterns: [{ routeId: "index", pattern: "/" }],
      initial: { ...initial, data: { fromServer: true } },
      fetchData: async () => {
        throw new Error("hydration must not fetch")
      },
      routeHooks: {
        index: {
          clientLoader: async ({ serverLoader }) => {
            hookRuns++
            return { hydrated: await serverLoader() }
          },
        },
      },
    })

    await r.hydrate()
    await r.hydrate()
    expect(hookRuns).toBe(1)
    expect(r.snapshot().data).toEqual({ hydrated: { fromServer: true } })
  })

  test("hydrating a server-rendered status page inside layouts keeps it, with no fetch or reload", async () => {
    const loaded: string[] = []
    const r = createClientRouter({
      patterns: [{ routeId: "index", pattern: "/" }],
      initial: { ...initial, routeId: "_404", path: "/gone", data: null },
      statusRoutes: { 404: "_404" },
      layoutStatusRoutes: { _404: true },
      fetchData: async () => {
        throw new Error("hydration must not fetch")
      },
      loadModule: async (id) => {
        loaded.push(id)
      },
      routeHooks: { _404: { clientLoader: async ({ serverLoader }) => serverLoader() } },
    })
    await r.hydrate()
    expect(r.snapshot().routeId).toBe("_404")
    expect(r.snapshot().data).toBeNull()
    expect(loaded).toEqual([])
  })

  test("clientAction prepares the request and exposes optimistic data, then keeps the server result", async () => {
    const realFetch = globalThis.fetch
    const bodies: string[] = []
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body))
      return new Response(JSON.stringify({ saved: true }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof globalThis.fetch
    try {
      const seen: unknown[] = []
      const r = createClientRouter({
        patterns,
        initial,
        routeHooks: {
          index: {
            clientAction: ({ body }) => ({
              body: `prepared:${String(body)}`,
              optimisticData: { pending: true },
            }),
          },
        },
      })
      r.subscribe(() => seen.push(r.snapshot().actionData))
      await r.submit("/", "raw", { revalidate: false })
      expect(bodies).toEqual(["prepared:raw"])
      expect(seen).toContainEqual({ pending: true })
      expect(r.snapshot().actionData).toEqual({ saved: true })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a clientLoader failure publishes no partial data", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      routeHooks: {
        user: {
          clientLoader: async () => {
            throw new Error("client loader failed")
          },
        },
      },
      fetchData: async () => ({ fromServer: true }),
    })
    await expect(r.navigate("/users/7")).rejects.toThrow("client loader failed")
    expect(r.snapshot()).toMatchObject({
      routeId: "index",
      path: "/",
      data: null,
      pending: false,
    })
  })

  test("a client-only search change re-renders WITHOUT re-running the loader", async () => {
    let fetches = 0
    const seenPending: boolean[] = []
    const r = createClientRouter({
      patterns: [{ routeId: "reports", pattern: "/reports" }],
      initial: {
        routeId: "reports",
        params: {},
        path: "/reports?tab=a",
        data: "D",
        pending: false,
      },
      fetchData: async () => {
        fetches++
        return "FRESH"
      },
      searchClientKeys: { reports: ["tab"] },
    })
    r.subscribe(() => seenPending.push(r.snapshot().pending))
    // Only `tab` (declared client-only) changed → publish the new URL, keep the data, never fetch.
    const clientOnly = r.navigate("/reports?tab=b")
    // installHistory reads this right after the call to decide whether the page leaves its first
    // document: a navigation that loads names its path before its first await, this one never does.
    expect(r.snapshot().pendingPath).toBeUndefined()
    await clientOnly
    expect(fetches).toBe(0)
    expect(seenPending).toEqual([false]) // no pending flash - it is a synchronous re-render
    expect(r.snapshot()).toMatchObject({ path: "/reports?tab=b", data: "D", pending: false })
    // A loader-affecting key (`page`) DOES revalidate, even though `tab` is client-only.
    const loading = r.navigate("/reports?tab=b&page=2")
    expect(r.snapshot().pendingPath).toBe("/reports?tab=b&page=2")
    await loading
    expect(fetches).toBe(1)
    expect(r.snapshot()).toMatchObject({ path: "/reports?tab=b&page=2", data: "FRESH" })
  })

  test("a failed fetch clears pending and rethrows (caller can fall back)", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        throw new Error("boom")
      },
    })
    await expect(r.navigate("/users/9")).rejects.toThrow("boom")
    expect(r.snapshot().pending).toBe(false)
  })

  test("unsubscribe stops notifications; match() is exposed", async () => {
    let notified = 0
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    const off = r.subscribe(() => {
      notified++
    })
    off()
    await r.navigate("/users/3")
    expect(notified).toBe(0)
    expect(r.match("/users/5")).toEqual({ routeId: "user", params: { id: "5" } })
  })

  test("the default fetchData GETs loader JSON with the X-Nifra-Data header", async () => {
    const calls: Array<{ url: string; header: string | null }> = []
    const realFetch = globalThis.fetch
    // cast: minimal fetch stub for the test - only the (url, init) shape is exercised.
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), header: new Headers(init?.headers).get("x-nifra-data") })
      return new Response(JSON.stringify({ id: "9" }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial }) // no fetchData → the default GET
      await r.navigate("/users/9")
      expect(r.snapshot().data).toEqual({ id: "9" })
      expect(calls).toEqual([{ url: "/users/9", header: "1" }])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("navigation sends retain context and merges server-retained layout slots", async () => {
    const calls: Array<Record<string, string | null>> = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push({
        data: headers.get("x-nifra-data"),
        from: headers.get("x-nifra-from"),
        retain: headers.get("x-nifra-retain"),
      })
      return Response.json({
        v: 1,
        data: { id: "9" },
        layoutData: [null, { project: "fresh" }],
        retained: [0],
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({
        patterns,
        initial: {
          ...initial,
          layoutData: [{ shell: "kept" }, { project: "old" }],
        },
      })
      await r.navigate("/users/9")
      expect(calls).toEqual([{ data: "1", from: "/", retain: "0,1" }])
      expect(r.snapshot().layoutData).toEqual([{ shell: "kept" }, { project: "fresh" }])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("terminal status headers render the configured client boundary without rejecting navigation", async () => {
    const loaded: string[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 404,
        headers: { "x-nifra-status": "404" },
      })) as unknown as typeof fetch
    try {
      const r = createClientRouter({
        patterns,
        initial,
        statusRoutes: { 404: "_404" },
        loadModule: async (id) => {
          loaded.push(id)
        },
      })
      await r.navigate("/users/missing")
      expect(loaded).toEqual(["user", "_404"])
      expect(r.snapshot()).toEqual({
        routeId: "_404",
        params: {},
        path: "/users/missing",
        data: null,
        layoutData: undefined,
        actionData: undefined,
        pending: false,
      })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  describe("a revalidation answered with a terminal status", () => {
    const shown: RouterState = {
      routeId: "user",
      params: { id: "7" },
      path: "/users/7",
      data: { name: "Ada" },
      layoutData: [{ shell: true }],
      actionData: { saved: true },
      pending: false,
    }
    // The action POST succeeds; every loader GET answers `status` as a terminal status.
    const stubFetch = (status: number): (() => void) => {
      const spy = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async (_url: string | URL | Request, init?: RequestInit) =>
            init?.method === "POST"
              ? new Response(JSON.stringify({ deleted: true }), {
                  headers: { "content-type": "application/json" },
                })
              : new Response(null, {
                  status,
                  headers: { "x-nifra-status": String(status) },
                }),
          { preconnect: globalThis.fetch.preconnect },
        ),
      )
      return () => spy.mockRestore()
    }
    const routerFor = (loaded: Array<readonly [string, string | undefined]>, inLayouts = false) =>
      createClientRouter({
        patterns,
        initial: shown,
        statusRoutes: { 401: "_401", 404: "_404" },
        layoutStatusRoutes: inLayouts ? { _401: true, _404: true } : {},
        loadModule: async (id, path) => {
          loaded.push([id, path])
        },
      })
    const statusPage = (routeId: string): RouterState => ({
      routeId,
      params: {},
      path: "/users/7",
      data: null,
      layoutData: undefined,
      actionData: undefined,
      pending: false,
    })

    test("invalidate renders the status route in the page's place", async () => {
      const restore = stubFetch(401)
      try {
        const loaded: Array<readonly [string, string | undefined]> = []
        const r = routerFor(loaded)
        await r.invalidate()
        expect(loaded).toEqual([["_401", "/users/7"]])
        expect(r.snapshot()).toEqual(statusPage("_401"))
      } finally {
        restore()
      }
    })

    test("a submit's revalidation renders the status route and drops the action's result", async () => {
      const restore = stubFetch(404)
      try {
        const loaded: Array<readonly [string, string | undefined]> = []
        const r = routerFor(loaded)
        await r.submit("/users/7", new URLSearchParams({ op: "delete" }))
        expect(loaded).toEqual([
          ["user", undefined],
          ["_404", "/users/7"],
        ])
        expect(r.snapshot()).toEqual(statusPage("_404"))
      } finally {
        restore()
      }
    })

    test("a status route inside layouts loads the page as a document instead", async () => {
      const restore = stubFetch(404)
      try {
        const r = routerFor([], true)
        await expect(r.invalidate()).rejects.toThrow(/_404 renders inside layouts/)
        expect(r.snapshot()).toEqual(shown)
        const failure = await r
          .submit("/users/7", new URLSearchParams({ op: "delete" }))
          .catch((error: unknown) => error)
        expect(redirectOf(failure)).toBe("/users/7")
        expect(r.snapshot()).toEqual(shown)
      } finally {
        restore()
      }
    })
  })

  test("the default fetchData throws on a non-OK response", async () => {
    const realFetch = globalThis.fetch
    // cast + matching params so the stub overlaps `typeof fetch` (Bun's, with `preconnect`).
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response("nope", { status: 500 })) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      await expect(r.navigate("/users/1")).rejects.toThrow(/500/)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("navigate follows a redirect to another route, moving pendingPath to the target", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (path, m) => {
        if (path === "/users/1")
          throw Object.assign(new Error("moved"), { redirectTo: "/users/2?from=1" })
        return { id: m.params.id }
      },
    })
    const pendingPaths: Array<string | undefined> = []
    r.subscribe(() => pendingPaths.push(r.snapshot().pendingPath))
    await r.navigate("/users/1")
    expect(r.snapshot()).toMatchObject({
      routeId: "user",
      params: { id: "2" },
      path: "/users/2?from=1",
      data: { id: "2" },
      pending: false,
    })
    expect(pendingPaths).toEqual(["/users/1", "/users/2?from=1", undefined])
  })

  test("a redirect loop stops after 20 redirects with its target", async () => {
    let loads = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        loads++
        throw Object.assign(new Error("moved"), { redirectTo: "/users/1" })
      },
    })
    const failure = await r.navigate("/users/1").catch((error: unknown) => error)
    expect((failure as { redirectTo?: string }).redirectTo).toBe("/users/1")
    expect(loads).toBe(21)
    expect(r.snapshot()).toMatchObject({ path: "/", pending: false })
  })

  test("a redirect out of the app rejects with its target", async () => {
    for (const target of [
      "https://id.example/auth",
      "//evil.example/x",
      "/users/2#bio",
      "/nowhere",
    ]) {
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async () => {
          throw Object.assign(new Error("moved"), { redirectTo: target })
        },
      })
      const failure = await r.navigate("/users/1").catch((error: unknown) => error)
      expect((failure as { redirectTo?: string }).redirectTo).toBe(target)
    }
  })

  test("the default fetchData fails a redirected navigation with its target, keeping the old page", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(null, {
        status: 204,
        headers: { "x-nifra-redirect": "/login?next=%2Fusers%2F1" },
      })) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      const failure = await r.navigate("/users/1").then(
        () => undefined,
        (error: unknown) => error,
      )
      expect(failure).toBeInstanceOf(Error)
      expect((failure as { redirectTo?: string }).redirectTo).toBe("/login?next=%2Fusers%2F1")
      expect(r.snapshot()).toMatchObject({ path: initial.path, pending: false })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("the default fetchData parses an x-ndjson body into data with deferred markers", async () => {
    const realFetch = globalThis.fetch
    // A deferred route streams NDJSON: line 1 (critical + placeholder) then the resolution line.
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response('{"feed":{"__nifra_deferred":0}}\n{"i":0,"v":"streamed"}\n', {
        headers: { "content-type": "application/x-ndjson" },
      })) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      await r.navigate("/users/9")
      const data = r.snapshot().data as {
        feed: { __nifra_deferred: true; promise: Promise<unknown> }
      }
      expect(data.feed.__nifra_deferred).toBe(true) // a marker (returned after line 1)
      expect(await data.feed.promise).toBe("streamed") // settled by the resolution line
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("default fetchData uses static _data.json for a prerendered path (no worker) [SSG P2.4]", async () => {
    const calls: Array<{ url: string; header: string | null }> = []
    const realFetch = globalThis.fetch
    const g = globalThis as { __NIFRA_PRERENDERED__?: string[] | undefined }
    g.__NIFRA_PRERENDERED__ = ["/users/9"] // this path was prerendered
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), header: new Headers(init?.headers).get("x-nifra-data") })
      return new Response(JSON.stringify({ id: "static" }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      await r.navigate("/users/9")
      expect(r.snapshot().data).toEqual({ id: "static" })
      // Fetched the static file (no x-nifra-data header) - not the dynamic worker route.
      expect(calls).toEqual([{ url: "/users/9/_data.json", header: null }])
    } finally {
      globalThis.fetch = realFetch
      g.__NIFRA_PRERENDERED__ = undefined
    }
  })

  test("a query-bearing navigation to a prerendered path renders on demand, as a hard request does", async () => {
    const calls: Array<{ url: string; header: string | null }> = []
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", ["/users/9"])
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input)
          calls.push({ url, header: new Headers(init?.headers).get("x-nifra-data") })
          return Response.json({ id: url.endsWith("/_data.json") ? "static" : url })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      const r = createClientRouter({ patterns, initial })
      await r.navigate("/users/9?tab=posts")
      expect(r.snapshot().data).toEqual({ id: "/users/9?tab=posts" })
      await r.navigate("/users/9#bio?not-a-query")
      expect(r.snapshot().data).toEqual({ id: "static" })
      expect(calls).toEqual([
        { url: "/users/9?tab=posts", header: "1" },
        { url: "/users/9/_data.json", header: null },
      ])
    } finally {
      fetchSpy.mockRestore()
      Reflect.deleteProperty(globalThis, "__NIFRA_PRERENDERED__")
    }
  })

  test("default fetchData falls back to the worker when the static _data.json is missing [SSG P2.4]", async () => {
    const calls: string[] = []
    const realFetch = globalThis.fetch
    const g = globalThis as { __NIFRA_PRERENDERED__?: string[] | undefined }
    g.__NIFRA_PRERENDERED__ = ["/users/9"]
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url))
      // static file 404s (e.g. a deferred route, or stale set) → the dynamic route answers.
      return String(url).endsWith("/_data.json")
        ? new Response("nope", { status: 404 })
        : new Response(JSON.stringify({ id: "dynamic" }), {
            headers: { "content-type": "application/json" },
          })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      await r.navigate("/users/9")
      expect(r.snapshot().data).toEqual({ id: "dynamic" }) // served by the worker fallback
      expect(calls).toEqual(["/users/9/_data.json", "/users/9"]) // tried static, then fell back
    } finally {
      globalThis.fetch = realFetch
      g.__NIFRA_PRERENDERED__ = undefined
    }
  })

  test("a query navigation starts while the prerender list is pending", async () => {
    const calls: string[] = []
    const list = Promise.withResolvers<Response>()
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", "/__nifra/prerendered.json")
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request) => {
          const url = String(input)
          calls.push(url)
          return url === "/__nifra/prerendered.json"
            ? list.promise
            : Response.json({ id: "dynamic" })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    const r = createClientRouter({ patterns, initial })
    const navigation = r.navigate("/users/9?tab=posts")
    try {
      await Bun.sleep(0)
      expect(calls).toEqual(["/__nifra/prerendered.json", "/users/9?tab=posts"])
      await navigation
      expect(r.snapshot().data).toEqual({ id: "dynamic" })
    } finally {
      list.resolve(Response.json(["/users/9"]))
      await navigation
      fetchSpy.mockRestore()
      Reflect.deleteProperty(globalThis, "__NIFRA_PRERENDERED__")
    }
  })

  test("default fetchData reads a handed-over list URL once and uses it like the inline list", async () => {
    const calls: string[] = []
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", "/__nifra/prerendered.json?v=list")
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request) => {
          const url = String(input)
          calls.push(url)
          if (url.startsWith("/__nifra/prerendered.json")) return Response.json(["/users/9"])
          return Response.json({ id: url.endsWith("/_data.json") ? "static" : "dynamic" })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      const r = createClientRouter({ patterns, initial })
      await r.navigate("/users/9")
      expect(r.snapshot().data).toEqual({ id: "static" })
      await r.navigate("/users/10")
      expect(r.snapshot().data).toEqual({ id: "dynamic" })
      expect(calls).toEqual([
        "/__nifra/prerendered.json?v=list",
        "/users/9/_data.json",
        "/users/10",
      ])
    } finally {
      fetchSpy.mockRestore()
      Reflect.deleteProperty(globalThis, "__NIFRA_PRERENDERED__")
    }
  })

  test("default fetchData stays on the dynamic path when the handed-over list fails", async () => {
    const calls: string[] = []
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", "/__nifra/prerendered.json?v=broken")
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request) => {
          const url = String(input)
          calls.push(url)
          if (url.startsWith("/__nifra/prerendered.json")) {
            return new Response("down", { status: 500 })
          }
          return Response.json({ id: "dynamic" })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      const r = createClientRouter({ patterns, initial })
      await r.navigate("/users/9")
      expect(r.snapshot().data).toEqual({ id: "dynamic" })
      expect(calls).toEqual(["/__nifra/prerendered.json?v=broken", "/users/9"])
    } finally {
      fetchSpy.mockRestore()
      Reflect.deleteProperty(globalThis, "__NIFRA_PRERENDERED__")
    }
  })

  test("prefetch warms the cache without publishing; navigate reuses it one-shot (no refetch)", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => {
        fetches++
        return { id: m.params.id }
      },
    })
    let notified = 0
    r.subscribe(() => {
      notified++
    })
    await r.prefetch("/users/7")
    expect(fetches).toBe(1) // prefetch fetched the data
    expect(notified).toBe(0) // ...but published no state (no re-render)
    await r.navigate("/users/7")
    expect(fetches).toBe(1) // navigate reused the prefetched data - no second fetch
    expect(r.snapshot().data).toEqual({ id: "7" })
    await r.navigate("/users/7")
    expect(fetches).toBe(2) // one-shot: the cached entry was consumed, so this refetches
  })

  test("a prefetch says so, and a payload with partially prerendered holes is not kept", async () => {
    const calls: Array<string | null> = []
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router calls it with (url, init) only.
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push(new Headers(init?.headers).get("x-nifra-prefetch"))
      const cart = { name: "cart", mode: "dynamic", status: "pending", ppr: true }
      return new Response(JSON.stringify({ v: 1, data: { id: "7" }, boundaries: { cart } }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      await r.prefetch("/users/7")
      await r.navigate("/users/7")
      expect(calls).toEqual(["1", null])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a route whose prefetch was unusable is not waited on again", async () => {
    const held = Promise.withResolvers<void>()
    const calls: Array<string | null> = []
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router calls it with (url, init) only.
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push(new Headers(init?.headers).get("x-nifra-prefetch"))
      if (calls.length === 3) await held.promise
      const cart = { name: "cart", mode: "dynamic", status: "pending", ppr: true }
      return new Response(JSON.stringify({ v: 1, data: { id: "7" }, boundaries: { cart } }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial })
      await r.prefetch("/users/7")
      await r.navigate("/")
      const warming = r.prefetch("/users/8")
      await r.navigate("/users/8")
      expect(calls.slice(-2)).toEqual(["1", null])
      held.resolve()
      await warming
    } finally {
      held.resolve()
      globalThis.fetch = realFetch
    }
  }, 1000)

  test("prefetch is a no-op when already cached or unmatched", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        fetches++
        return {}
      },
    })
    await r.prefetch("/users/1")
    await r.prefetch("/users/1") // already cached → no-op
    await r.prefetch("/nope/unknown") // unmatched → no-op
    expect(fetches).toBe(1)
  })

  test("prefetch cache is bounded - evicts the oldest past the cap", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => {
        fetches++
        return { id: m.params.id }
      },
    })
    for (let i = 0; i < 12; i++) await r.prefetch(`/users/${i}`) // cap is 10 → oldest evicted
    expect(fetches).toBe(12)
    await r.navigate("/users/0") // evicted → must refetch
    expect(fetches).toBe(13)
    await r.navigate("/users/11") // still cached → no refetch
    expect(fetches).toBe(13)
  })

  test("the prefetch cap evicts at exactly ten entries", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => {
        fetches++
        return { id: m.params.id }
      },
    })
    for (let i = 0; i < 11; i++) await r.prefetch(`/users/${i}`)
    expect(fetches).toBe(11)
    await r.navigate("/users/0") // the eleventh prefetch evicted it
    expect(fetches).toBe(12)
  })

  test("a prefetch older than 30 seconds is not used, and prefetching again replaces it", async () => {
    // A link warmed as it scrolled into view can be clicked long after: that click loads it again.
    let fetches = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => {
        fetches++
        return { id: m.params.id, fetch: fetches }
      },
    })
    try {
      setSystemTime(new Date("2026-10-01T00:00:00Z"))
      await r.prefetch("/users/7")
      setSystemTime(new Date("2026-10-01T00:00:29Z"))
      await r.prefetch("/users/7") // still fresh → no-op
      expect(fetches).toBe(1)
      setSystemTime(new Date("2026-10-01T00:00:31Z"))
      await r.navigate("/users/7") // stale → the navigation fetches
      expect(fetches).toBe(2)
      expect(r.snapshot().data).toEqual({ id: "7", fetch: 2 })

      await r.prefetch("/users/8")
      setSystemTime(new Date("2026-10-01T00:01:10Z"))
      await r.prefetch("/users/8") // stale → warmed again
      expect(fetches).toBe(4)
      await r.navigate("/users/8") // the fresh copy is used
      expect(fetches).toBe(4)
      expect(r.snapshot().data).toEqual({ id: "8", fetch: 4 })
    } finally {
      setSystemTime()
    }
  })

  describe("a warmed prefetch never outlives a mutation or the visitor it was loaded for", () => {
    // `whoami` stands for the session cookie: the stubbed action below changes it.
    const routerFor = (state: { whoami: string; version: number }) =>
      createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => ({ id: m.params.id, ...state }),
      })
    const withAction = async (
      act: () => Promise<unknown>,
      onPost: () => void,
      revalidate?: string,
    ): Promise<void> => {
      const realFetch = globalThis.fetch
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router only posts actions through it here.
      globalThis.fetch = (async (_url: string, _init?: RequestInit) => {
        onPost()
        const headers = new Headers({ "content-type": "application/json" })
        if (revalidate !== undefined) headers.set("x-nifra-revalidate", revalidate)
        return new Response(JSON.stringify({ ok: true }), { headers })
      }) as typeof fetch
      try {
        await act()
      } finally {
        globalThis.fetch = realFetch
      }
    }

    test("a page action, and a fetcher action, drop every warmed page", async () => {
      const state = { whoami: "alice", version: 0 }
      const r = routerFor(state)
      await r.prefetch("/users/7")
      await withAction(
        () => r.submit("/login", new URLSearchParams()),
        () => {
          state.whoami = "bob"
        },
      )
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ id: "7", whoami: "bob", version: 0 })

      await r.prefetch("/users/8")
      await withAction(
        () => r.fetcher("cart").submit("/cart", new URLSearchParams()),
        () => {
          state.version = 1
        },
      )
      await r.navigate("/users/8")
      expect(r.snapshot().data).toEqual({ id: "8", whoami: "bob", version: 1 })
    })

    test("an action's X-Nifra-Revalidate drops the warmed copy of each changed path", async () => {
      const state = { whoami: "alice", version: 0 }
      const r = routerFor(state)
      await r.prefetch("/users/7")
      await withAction(
        () => r.submit("/", new URLSearchParams(), { revalidate: false }),
        () => {
          state.version = 1
        },
        "/users/7",
      )
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ id: "7", whoami: "alice", version: 1 })
    })

    test("a prefetch still in flight when an action lands is not kept", async () => {
      const state = { whoami: "alice", version: 0 }
      let release = (): void => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let fetches = 0
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          fetches++
          const seen = { id: m.params.id, ...state }
          if (fetches === 1) await held
          return seen
        },
      })
      const warming = r.prefetch("/users/7")
      await withAction(
        () => r.submit("/login", new URLSearchParams()),
        () => {
          state.whoami = "bob"
        },
      )
      release()
      await warming
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ id: "7", whoami: "bob", version: 0 })
    })

    test("invalidating a path drops a prefetch of it still in flight", async () => {
      const state = { whoami: "alice", version: 0 }
      let release = (): void => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let fetches = 0
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          fetches++
          const seen = { id: m.params.id, ...state }
          if (fetches === 1) await held
          return seen
        },
      })
      const warming = r.prefetch("/users/7")
      state.version = 1
      await r.invalidate(["/users/7"])
      release()
      await warming
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ id: "7", whoami: "alice", version: 1 })
    })

    test("a prefetch whose identity epoch changes while it loads is not kept", async () => {
      const state = { whoami: "alice", version: 0 }
      let release = (): void => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let fetches = 0
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          fetches++
          const seen = { id: m.params.id, ...state }
          if (fetches === 1) await held
          return seen
        },
      })
      const described = Object.getOwnPropertyDescriptor(globalThis, "document")
      const cookies = { cookie: "nifra-epoch=one" }
      Object.defineProperty(globalThis, "document", { value: cookies, configurable: true })
      try {
        const warming = r.prefetch("/users/7")
        state.whoami = "bob"
        cookies.cookie = "nifra-epoch=two"
        release()
        await warming
        await r.navigate("/users/7")
        expect(r.snapshot().data).toEqual({ id: "7", whoami: "bob", version: 0 })
      } finally {
        if (described === undefined) Reflect.deleteProperty(globalThis, "document")
        else Object.defineProperty(globalThis, "document", described)
      }
    })

    test("identityChanged() and a changed identity epoch drop warmed pages", async () => {
      const state = { whoami: "alice", version: 0 }
      const r = routerFor(state)
      await r.prefetch("/users/7")
      state.whoami = "bob"
      identityChanged()
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ id: "7", whoami: "bob", version: 0 })

      const described = Object.getOwnPropertyDescriptor(globalThis, "document")
      const cookies = { cookie: "nifra-epoch=one" }
      Object.defineProperty(globalThis, "document", { value: cookies, configurable: true })
      try {
        await r.prefetch("/users/8")
        state.whoami = "carol"
        cookies.cookie = "nifra-epoch=two"
        await r.navigate("/users/8")
        expect(r.snapshot().data).toEqual({ id: "8", whoami: "carol", version: 0 })
      } finally {
        if (described === undefined) Reflect.deleteProperty(globalThis, "document")
        else Object.defineProperty(globalThis, "document", described)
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
    const IDLE = { pending: false, data: undefined }

    test("identityChanged() returns every fetcher to idle and tells it, and a load in flight loads again", async () => {
      const state = { whoami: "alice", version: 0 }
      let release = (): void => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let fetches = 0
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          fetches++
          const seen = { id: m.params.id, ...state }
          if (fetches === 2) await held
          return seen
        },
      })
      await r.fetcher("cart").load("/users/7")
      let told = 0
      r.fetcher("cart").subscribe(() => {
        told++
      })
      const loading = r.fetcher("late").load("/users/8")
      state.whoami = "bob"
      identityChanged()
      expect([r.fetcher("cart").snapshot(), told]).toEqual([IDLE, 1])
      release()
      await loading
      expect(r.fetcher("late").snapshot()).toEqual({
        pending: false,
        data: { id: "8", whoami: "bob", version: 0 },
      })
    })

    test("a new identity epoch returns fetchers to idle on the next read, and tells them after it", async () => {
      await withEpoch(async (rotate) => {
        const r = routerFor({ whoami: "alice", version: 0 })
        await r.fetcher("cart").load("/users/7")
        let told = 0
        r.fetcher("cart").subscribe(() => {
          told++
        })
        await rotate("two")
        // Read while a component renders: its subscribers hear once the render is over.
        expect([r.fetcher("cart").snapshot(), told]).toEqual([IDLE, 0])
        await Promise.resolve()
        expect(told).toBe(1)

        await r.fetcher("cart").load("/users/7")
        await rotate("three")
        expect(r.fetchers().map((fetcher) => fetcher.snapshot())).toEqual([IDLE])
      })
    })

    test("a fetcher load or submit that starts after a new epoch keeps what it reads", async () => {
      await withEpoch(async (rotate) => {
        const state = { whoami: "alice", version: 0 }
        const r = routerFor(state)
        const cart = r.fetcher("cart")
        await cart.load("/users/7")
        state.whoami = "bob"
        await rotate("two")
        await cart.load("/users/7")
        expect(r.fetcher("cart").snapshot().data).toEqual({ id: "7", whoami: "bob", version: 0 })

        await rotate("three")
        await withAction(
          () => cart.submit("/cart", new URLSearchParams()),
          () => {},
        )
        expect(r.fetcher("cart").snapshot()).toEqual({
          pending: false,
          data: undefined,
          actionData: { ok: true },
        })
      })
    })

    test("an identity change clears in-flight fetcher refreshes without restarting them", async () => {
      const gated = Promise.withResolvers<void>()
      const held = Promise.withResolvers<void>()
      let reads = 0
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (path) => {
          if (path === "/users/7" && ++reads === 2) {
            gated.resolve()
            await held.promise
          }
          return { path }
        },
      })
      const reader = r.fetcher("reader")
      await reader.load("/users/7")
      const refresh = r.invalidate(["/users/7"])
      await gated.promise
      let notified = false
      const unsubscribe = r.subscribeFetchers(() => {
        notified = true
      })
      identityChanged()
      const notifiedOnChange = notified
      unsubscribe()
      held.resolve()
      await refresh
      expect(notifiedOnChange).toBe(true)
      expect(reader.snapshot()).toEqual(IDLE)
      expect(reads).toBe(2)
    })

    test("a fetcher submit keeps its answer, and stays pending, when the visitor changes during its POST", async () => {
      const r = routerFor({ whoami: "alice", version: 0 })
      const cart = r.fetcher("cart")
      await cart.load("/users/7")
      let answer = (_response: Response): void => {}
      const realFetch = globalThis.fetch
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router only posts the action through it here.
      globalThis.fetch = ((_url: string, _init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          answer = resolve
        })) as typeof fetch
      try {
        const posting = cart.submit("/cart", new URLSearchParams())
        await settled()
        identityChanged()
        expect(cart.snapshot()).toEqual({ pending: true, data: undefined })
        answer(Response.json({ ok: true }))
        await posting
      } finally {
        globalThis.fetch = realFetch
      }
      expect(cart.snapshot()).toEqual({ pending: false, data: undefined, actionData: { ok: true } })
    })

    const settled = () => new Promise((resolve) => setImmediate(resolve))
    const as = (whoami: string, id = "7") => ({ id, whoami, version: 0 })
    const gate = () => {
      let open = (): void => {}
      const opened = new Promise<void>((resolve) => {
        open = resolve
      })
      return { opened, open }
    }

    test("a superseded hydration does not restart the identity reload", async () => {
      await withEpoch(async (rotate) => {
        const hydration = gate()
        const requests: Array<{ readonly resolve: () => void }> = []
        const r = createClientRouter({
          patterns,
          initial,
          fetchData: (path) =>
            new Promise((resolve) => {
              requests.push({ resolve: () => resolve({ from: path }) })
            }),
          routeHooks: {
            index: {
              clientLoader: async ({ serverLoader, signal }) => {
                await hydration.opened
                if (signal.aborted) return { ignored: true }
                return serverLoader()
              },
            },
          },
        })
        const hydrating = r.hydrate()
        try {
          await rotate("two")
          r.snapshot()
          await settled()
          hydration.open()
          await hydrating
          await settled()
          expect(requests).toHaveLength(1)

          requests[0]?.resolve()
          await settled()
          expect(r.snapshot()).toMatchObject({ data: { from: "/" }, pending: false })
        } finally {
          hydration.open()
          for (const request of requests) request.resolve()
          await settled()
        }
      })
    })

    test("identityChanged() reloads the page on screen, shown as loaded and pending until it lands", async () => {
      const state = { whoami: "alice", version: 0 }
      const r = routerFor(state)
      await r.navigate("/users/7")
      state.whoami = "bob"
      identityChanged()
      expect([r.snapshot().pending, r.snapshot().data]).toEqual([true, as("alice")])
      await settled()
      expect([r.snapshot().pending, r.snapshot().data]).toEqual([false, as("bob")])
    })

    test("a navigation in flight when the visitor changes loads again, and its first answer never shows", async () => {
      const state = { whoami: "alice", version: 0 }
      const first = gate()
      const asked: string[] = []
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          const seen = { id: m.params.id, ...state }
          asked.push(seen.whoami)
          if (asked.length === 1) await first.opened
          return seen
        },
      })
      const going = r.navigate("/users/7")
      while (asked.length < 1) await Promise.resolve()
      state.whoami = "bob"
      identityChanged()
      first.open()
      await going
      await settled()
      expect([asked, r.snapshot().path, r.snapshot().data]).toEqual([
        ["alice", "bob"],
        "/users/7",
        as("bob"),
      ])
    })

    // A sign-out posted while the page loads for whoever is signed in: the POST answers once `posted`
    // opens, and the page's loader once `revalidated` does.
    const signOut = async (changeDuring: "post" | "revalidation") => {
      const state = { whoami: "alice", version: 0 }
      const posted = gate()
      const revalidated = gate()
      const asked: string[] = []
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          const seen = { id: m.params.id, ...state }
          asked.push(seen.whoami)
          if (asked.length === 2) await revalidated.opened
          return seen
        },
      })
      await r.navigate("/users/7")
      const realFetch = globalThis.fetch
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router only posts the action through it here.
      globalThis.fetch = (async (_url: string, _init?: RequestInit) => {
        await posted.opened
        return Response.json({ ok: true })
      }) as typeof fetch
      try {
        const submitting = r.submit("/logout", new URLSearchParams())
        if (changeDuring === "post") {
          state.whoami = "bob"
          identityChanged()
          posted.open()
          revalidated.open()
        } else {
          posted.open()
          while (asked.length < 2) await Promise.resolve()
          state.whoami = "bob"
          identityChanged()
          revalidated.open()
        }
        await submitting
        await settled()
      } finally {
        globalThis.fetch = realFetch
      }
      return { asked, shown: r.snapshot() }
    }

    test("a submit in flight when the visitor changes finishes, and its page answers for the new visitor", async () => {
      const { asked, shown } = await signOut("post")
      expect([asked, shown.data, shown.actionData]).toEqual([
        ["alice", "bob"],
        as("bob"),
        { ok: true },
      ])
    })

    test("a submit whose page was reloading when the visitor changed reloads it again once it settles", async () => {
      const { asked, shown } = await signOut("revalidation")
      expect([asked, shown.data, shown.pending]).toEqual([
        ["alice", "alice", "bob"],
        as("bob"),
        false,
      ])
    })

    test("a sign-in answered with a new epoch keeps its answer, and the page loads once for it", async () => {
      await withEpoch(async (rotate) => {
        const state = { whoami: "alice", version: 0 }
        let fetches = 0
        const r = createClientRouter({
          patterns,
          initial,
          fetchData: async (_p, m) => {
            fetches++
            return { id: m.params.id, ...state }
          },
        })
        await r.navigate("/users/7")
        let epoch = 1
        const realFetch = globalThis.fetch
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router only posts actions through it here.
        globalThis.fetch = (async (_url: string, _init?: RequestInit) => {
          epoch++
          await rotate(String(epoch))
          state.whoami = epoch === 2 ? "bob" : "carol"
          return Response.json({ ok: true })
        }) as typeof fetch
        try {
          await r.submit("/login", new URLSearchParams())
          // The render after it reads the new epoch, which the page already loaded under.
          r.snapshot()
          await settled()
          expect([r.snapshot().data, r.snapshot().actionData, fetches]).toEqual([
            as("bob"),
            { ok: true },
            2,
          ])
          await r.fetcher("form").submit("/login", new URLSearchParams())
          r.snapshot()
          await settled()
        } finally {
          globalThis.fetch = realFetch
        }
        expect([r.fetcher("form").snapshot().actionData, r.snapshot().data, fetches]).toEqual([
          { ok: true },
          as("carol"),
          3,
        ])
      })
    })

    test("an action redirect after an epoch rotation marks its landing page current", async () => {
      await withEpoch(async (rotate) => {
        const state = { whoami: "alice", version: 0 }
        let fetches = 0
        const r = createClientRouter({
          patterns,
          initial,
          fetchData: async (_p, m) => {
            fetches++
            return { id: m.params.id, ...state }
          },
        })
        await r.navigate("/users/7")
        const realFetch = globalThis.fetch
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router only posts the action through it here.
        globalThis.fetch = (async (_url: string, _init?: RequestInit) => {
          await rotate("two")
          state.whoami = "bob"
          return new Response(null, {
            status: 204,
            headers: { "x-nifra-redirect": "/users/9" },
          })
        }) as typeof fetch
        try {
          await r.submit("/login", new URLSearchParams())
          r.snapshot()
          await settled()
        } finally {
          globalThis.fetch = realFetch
        }
        expect([r.snapshot().data, fetches]).toEqual([as("bob", "9"), 2])
      })
    })

    test("a new identity epoch reloads the page on screen once, after the read that sees it", async () => {
      await withEpoch(async (rotate) => {
        const state = { whoami: "alice", version: 0 }
        let fetches = 0
        const r = createClientRouter({
          patterns,
          initial,
          fetchData: async (_p, m) => {
            fetches++
            return { id: m.params.id, ...state }
          },
        })
        await r.navigate("/users/7")
        state.whoami = "bob"
        await rotate("two")
        // Read while a component renders: the reload starts once the render is over.
        expect([r.snapshot().pending, r.snapshot().data]).toEqual([false, as("alice")])
        await settled()
        expect([r.snapshot().data, fetches]).toEqual([as("bob"), 2])

        // A navigation that sees the epoch first already loads for the new visitor.
        state.whoami = "carol"
        await rotate("three")
        await r.navigate("/users/8")
        await settled()
        expect([r.snapshot().data, fetches]).toEqual([as("carol", "8"), 3])

        // identityChanged() with the cookie its response set is one change.
        state.whoami = "dave"
        await rotate("four")
        identityChanged()
        await settled()
        r.snapshot()
        await settled()
        expect([r.snapshot().data, fetches]).toEqual([as("dave", "8"), 4])
      })
    })

    // The first load waits on `first`; `later` answers every load after it.
    const caught = (later: (seen: ReturnType<typeof as>) => Promise<ReturnType<typeof as>>) => {
      const state = { whoami: "alice", version: 0 }
      const first = gate()
      const asked: string[] = []
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          const seen = { id: m.params.id ?? "", ...state }
          asked.push(seen.whoami)
          if (asked.length !== 1) return later(seen)
          await first.opened
          return seen
        },
      })
      const change = async () => {
        while (asked.length < 1) await Promise.resolve()
        state.whoami = "bob"
        identityChanged()
        first.open()
      }
      return { r, asked, change }
    }

    test("a navigation the visitor change caught settles for its caller once the new visitor's page is on screen", async () => {
      const { r, asked, change } = caught(async (seen) => seen)
      let landed: unknown
      const going = r.navigate("/users/7").then(() => {
        landed = r.snapshot().data
      })
      await change()
      await going
      expect([landed, asked]).toEqual([as("bob"), ["alice", "bob"]])
    })

    test("a navigation whose load again for the new visitor fails rejects to its caller", async () => {
      const { r, change } = caught(async () => {
        throw new Error("offline")
      })
      const going = r.navigate("/users/7")
      await change()
      let failed: unknown
      try {
        await going
      } catch (error) {
        failed = error
      }
      // The page left on screen, loaded for the previous visitor, reloads on its own.
      await settled()
      expect([failed instanceof Error && failed.message, r.snapshot().pending]).toEqual([
        "offline",
        false,
      ])
    })

    test("invalidate() the visitor change caught resolves once the new visitor's data is on screen", async () => {
      const state = { whoami: "alice", version: 0 }
      const held = gate()
      const again = gate()
      const asked: string[] = []
      const r = createClientRouter({
        patterns,
        initial,
        fetchData: async (_p, m) => {
          const seen = { id: m.params.id ?? "", ...state }
          const call = asked.push(seen.whoami)
          if (call === 2) await held.opened
          if (call === 3) await again.opened
          return seen
        },
      })
      await r.navigate("/users/7")
      let resolved = false
      const refreshing = r.invalidate().then(() => {
        resolved = true
      })
      while (asked.length < 2) await Promise.resolve()
      state.whoami = "bob"
      identityChanged()
      held.open()
      await settled()
      const early = resolved
      again.open()
      await refreshing
      expect([early, r.snapshot().data, asked]).toEqual([
        false,
        as("bob"),
        ["alice", "alice", "bob"],
      ])
    })

    test("a server that rotates the epoch on every response costs a bounded number of loads, never a loop", async () => {
      await withEpoch(async (rotate) => {
        const state = { whoami: "alice", version: 0 }
        let rotations = 0
        let fetches = 0
        const r = createClientRouter({
          patterns,
          initial,
          fetchData: async (_p, m) => {
            fetches++
            await rotate(`r${++rotations}`)
            return { id: m.params.id, ...state }
          },
        })
        const render = async () => {
          for (let i = 0; i < 5; i++) {
            r.snapshot()
            await settled()
          }
        }
        await r.navigate("/users/7")
        await render()
        expect(fetches).toBe(2)

        // A reload for a visitor change loads once more for the change its own response makes, and
        // takes the next as its own.
        identityChanged()
        await render()
        expect([fetches, r.snapshot().pending]).toEqual([4, false])
      })
    })
  })

  test("submit posts the action in data mode, then revalidates the active loader", async () => {
    const posts: Array<{ method: string | undefined; header: string | null }> = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      posts.push({ method: init?.method, header: new Headers(init?.headers).get("x-nifra-data") })
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "7" },
        path: "/users/7",
        data: { n: 0 },
        pending: false,
      },
      fetchData: async () => {
        loaderCalls++
        return { n: loaderCalls } // revalidation returns fresh data
      },
    })
    try {
      await r.submit("/users/7", new URLSearchParams({ x: "1" }))
      expect(posts[0]).toEqual({ method: "POST", header: "1" }) // posted in data mode
      expect(r.snapshot().actionData).toEqual({ ok: true }) // action data published
      expect(r.snapshot().data).toEqual({ n: 1 }) // loader revalidated
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a submit's revalidation fetch is aborted when a navigation supersedes it", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch
    let calls = 0
    let revalSignal: AbortSignal | undefined
    let releaseReval = (): void => {}
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m, signal) => {
        calls += 1
        if (calls === 1) {
          // the submit's revalidation fetch - hang so a navigation can supersede it mid-flight
          revalSignal = signal
          await new Promise<void>((res) => {
            releaseReval = res
          })
          return {}
        }
        return { id: m.params.id } // the superseding navigation's own fetch
      },
    })
    try {
      const submitP = r.submit("/", new URLSearchParams())
      await new Promise((res) => setTimeout(res, 0)) // let the POST settle + revalidation start
      expect(revalSignal).toBeDefined()
      expect(revalSignal?.aborted).toBe(false)
      await r.navigate("/users/7") // supersede → aborts the submit's in-flight revalidation
      expect(revalSignal?.aborted).toBe(true)
      releaseReval()
      await submitP.catch(() => {})
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a superseded submit failure does not clear the newer navigation's pending state", async () => {
    let postStarted = false
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Promise<Response>(() => {
          postStarted = true
        }),
    })
    let resolveNavigation: ((data: unknown) => void) | undefined
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () =>
        new Promise((resolve) => {
          resolveNavigation = resolve
        }),
    })
    try {
      const submitting = r.submit(`http://127.0.0.1:${server.port}/`, new URLSearchParams())
      while (!postStarted) await Bun.sleep(0)
      const navigating = r.navigate("/users/7")
      while (resolveNavigation === undefined) await Bun.sleep(0)
      server.stop(true)
      await expect(submitting).rejects.toThrow()
      expect(r.snapshot().pending).toBe(true)
      resolveNavigation({ id: "7" })
      await navigating
    } finally {
      server.stop(true)
    }
  })

  test("fetcher.submit aborts the fetcher's prior in-flight load", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch
    let loadSignal: AbortSignal | undefined
    let releaseLoad = (): void => {}
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, _m, signal) => {
        loadSignal = signal
        await new Promise<void>((res) => {
          releaseLoad = res
        })
        return {}
      },
    })
    try {
      const f = r.fetcher("k")
      const loadP = f.load("/users/7") // hangs, capturing the load's signal
      await new Promise((res) => setTimeout(res, 0))
      expect(loadSignal?.aborted).toBe(false)
      const submitP = f.submit("/users/7", new URLSearchParams()) // supersedes the in-flight load
      expect(loadSignal?.aborted).toBe(true) // the prior load's fetch was aborted (sync, before its POST)
      releaseLoad()
      await Promise.allSettled([loadP, submitP])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a fetcher load that FAILS doesn't set loadedPath - no spurious revalidation refetch", async () => {
    const realFetch = globalThis.fetch
    // A mutation POST that declares it changed /users/7 (the path whose load failed).
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "x-nifra-revalidate": "/users/7" },
      })) as typeof fetch
    const calls: string[] = []
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (p) => {
        calls.push(p)
        if (p === "/users/7") throw new Error("load failed")
        return {}
      },
    })
    try {
      const failer = r.fetcher("failer")
      await expect(failer.load("/users/7")).rejects.toThrow("load failed")
      expect(calls).toEqual(["/users/7"]) // one (failed) attempt; loadedPath must stay unset

      // A different fetcher mutates and revalidates /users/7 → refreshMounted iterates ALL fetchers.
      // With the bug, `failer` (loadedPath wrongly === "/users/7") would refetch it; with the fix it
      // never showed /users/7, so it doesn't.
      await r.fetcher("mutator").submit("/things", new URLSearchParams())
      expect(calls).toEqual(["/users/7"]) // still just one - no spurious refetch by `failer`
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("submit follows an action redirect (X-Nifra-Redirect) as a client navigation", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(null, {
        status: 204,
        headers: { "x-nifra-redirect": "/users/9" },
      })) as typeof fetch
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => ({ id: m.params.id }), // loads the redirect target
    })
    try {
      await r.submit("/", new URLSearchParams())
      expect(r.snapshot()).toEqual({
        routeId: "user",
        params: { id: "9" },
        path: "/users/9",
        data: { id: "9" },
        actionData: undefined,
        pending: false,
      })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("an action redirect loads the target's whole chain unless revalidate is false", async () => {
    const realFetch = globalThis.fetch
    const retainHints: Array<string | null> = []
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response(null, { status: 204, headers: { "x-nifra-redirect": "/users/9" } })
      }
      retainHints.push(new Headers(init?.headers).get("x-nifra-retain"))
      return Response.json({ v: 1, data: { id: "9" }, layoutData: [{ shell: "fresh" }] })
    }) as typeof fetch
    const start: RouterState = { ...initial, layoutData: [{ shell: "old" }] }
    try {
      const r = createClientRouter({ patterns, initial: start })
      await r.submit("/", new URLSearchParams())
      // No retain hint: the action may have changed what the layout shows.
      expect(retainHints).toEqual([null])
      expect(r.snapshot().layoutData).toEqual([{ shell: "fresh" }])

      const kept = createClientRouter({ patterns, initial: start })
      await kept.submit("/", new URLSearchParams(), { revalidate: false })
      expect(retainHints).toEqual([null, "0"])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("an action redirect the router cannot follow rejects with its target", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 204,
        headers: { "x-nifra-redirect": "https://id.example/auth" },
      })) as unknown as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
      const failure = await r.submit("/", new URLSearchParams()).catch((error: unknown) => error)
      expect((failure as { redirectTo?: string }).redirectTo).toBe("https://id.example/auth")
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("an action redirect to a script URL names the current page, never the script", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 204,
        headers: { "x-nifra-redirect": "javascript:alert(document.domain)" },
      })) as unknown as typeof fetch
    try {
      const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
      const failure = await r.submit("/", new URLSearchParams()).catch((error: unknown) => error)
      expect((failure as { redirectTo?: string }).redirectTo).toBe("/")
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("once the action ran, a failure names the page to load instead of posting again", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ saved: true })) as unknown as typeof fetch
    const start: RouterState = {
      ...initial,
      routeId: "user",
      params: { id: "1" },
      path: "/users/1",
      layoutData: [1],
    }
    try {
      const failing = createClientRouter({
        patterns,
        initial: start,
        fetchData: async () => {
          throw new Error("offline")
        },
      })
      const failure = await failing
        .submit("/users/1", new URLSearchParams())
        .catch((e: unknown) => e)
      expect((failure as { redirectTo?: string }).redirectTo).toBe("/users/1")
      expect(failing.snapshot()).toMatchObject({
        path: "/users/1",
        layoutData: [1],
        pending: false,
      })

      // A navigation that supersedes the reload owns the page: the submit settles quietly.
      const loads: Array<() => void> = []
      const superseded = createClientRouter({
        patterns,
        initial: start,
        fetchData: (_path, _match, signal) =>
          new Promise((resolve, reject) => {
            loads.push(() => resolve({}))
            signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            )
          }),
      })
      const submitting = superseded.submit("/users/1", new URLSearchParams())
      while (loads.length === 0) await Bun.sleep(1)
      const navigating = superseded.navigate("/")
      while (loads.length === 1) await Bun.sleep(1)
      loads[1]?.()
      await navigating
      await expect(submitting).resolves.toBeUndefined()
      expect(superseded.snapshot()).toMatchObject({ routeId: "index", path: "/", pending: false })
      expect(superseded.snapshot().documentLoad).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a failed submit clears pending and rethrows", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: string, _init?: RequestInit): Promise<Response> => {
      throw new TypeError("offline")
    }) as typeof fetch
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    try {
      await expect(r.submit("/", new URLSearchParams())).rejects.toThrow(/offline/)
      expect(r.snapshot().pending).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a non-2xx answer names the page to load: the action may have run before it failed", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("nope", { status: 500 }),
    )
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    try {
      const failure = await r.submit("/", new URLSearchParams()).catch((e: unknown) => e)
      expect(redirectOf(failure)).toBe("/")
      expect(failure instanceof Error ? String(failure.cause) : "").toMatch(/500/)
      expect(r.snapshot().pending).toBe(false)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("submit publishes the in-flight FormData submission, then clears it on success", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "7" },
        path: "/users/7",
        data: { items: ["a"] },
        pending: false,
      },
      fetchData: async () => ({ items: ["a", "b"] }), // revalidation adds the submitted item
    })
    // Record the submission on every publish: the first is the optimistic (pending) window.
    const submissions: Array<Submission | undefined> = []
    r.subscribe(() => submissions.push(r.snapshot().submission))
    const fd = new FormData()
    fd.set("text", "b")
    try {
      await r.submit("/users/7", fd)
    } finally {
      globalThis.fetch = realFetch
    }
    // The optimistic window exposes the submission so a component can render its expected view.
    const optimistic = submissions[0]
    expect(optimistic?.action).toBe("/users/7")
    expect(optimistic?.formData.get("text")).toBe("b")
    // Reconciled: submission cleared (real data now drives the view) + loader revalidated.
    expect(r.snapshot().submission).toBeUndefined()
    expect(r.snapshot().data).toEqual({ items: ["a", "b"] })
  })

  test("submit clears the submission on error, leaving data untouched (revert basis)", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response("nope", { status: 500 })) as typeof fetch
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "7" },
        path: "/users/7",
        data: { items: ["a"] },
        pending: false,
      },
      fetchData: async () => ({ items: ["a", "b"] }),
    })
    const fd = new FormData()
    fd.set("text", "b")
    try {
      await expect(r.submit("/users/7", fd)).rejects.toThrow(/redirected to \/users\/7/)
    } finally {
      globalThis.fetch = realFetch
    }
    // Revert: submission gone, pending cleared, and `data` is the untouched pre-submit value - so
    // the optimistic entry vanishes and the original list shows through (no special handling).
    expect(r.snapshot().submission).toBeUndefined()
    expect(r.snapshot().pending).toBe(false)
    expect(r.snapshot().data).toEqual({ items: ["a"] })
  })

  test("submit does not expose a submission for a non-FormData body", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch
    const r = createClientRouter({
      patterns,
      initial: { routeId: "user", params: { id: "7" }, path: "/users/7", data: {}, pending: false },
      fetchData: async () => ({}),
    })
    const submissions: Array<Submission | undefined> = []
    r.subscribe(() => submissions.push(r.snapshot().submission))
    try {
      await r.submit("/users/7", new URLSearchParams({ x: "1" }))
    } finally {
      globalThis.fetch = realFetch
    }
    // URLSearchParams isn't FormData → no optimistic submission is ever published.
    expect(submissions.every((s) => s === undefined)).toBe(true)
  })

  test("submit with revalidate:false skips the loader re-fetch (data kept, actionData set)", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ created: 99 }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "7" },
        path: "/users/7",
        data: { n: 0 },
        pending: false,
      },
      fetchData: async () => {
        loaderCalls++
        return { n: loaderCalls }
      },
    })
    try {
      await r.submit("/users/7", new URLSearchParams({ x: "1" }), { revalidate: false })
      expect(loaderCalls).toBe(0) // the active loader was NOT revalidated
      expect(r.snapshot().data).toEqual({ n: 0 }) // current data kept as-is (no re-fetch)
      expect(r.snapshot().actionData).toEqual({ created: 99 }) // the action's data still published
      expect(r.snapshot().pending).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("invalidate([active]) refetches the active loader and republishes fresh data", async () => {
    let n = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        n++
        return { v: n }
      },
    })
    await r.navigate("/users/7") // populates the cache (n=1)
    expect(r.snapshot().data).toEqual({ v: 1 })
    await r.invalidate(["/users/7"]) // active path is targeted → refetch + republish
    expect(n).toBe(2)
    expect(r.snapshot().data).toEqual({ v: 2 })
    expect(r.snapshot().pending).toBe(false)
  })

  test("invalidate() with no args refreshes the active route", async () => {
    let n = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        n++
        return { v: n }
      },
    })
    await r.navigate("/users/7") // n=1
    await r.invalidate() // invalidate-all → the active route refreshes
    expect(n).toBe(2)
    expect(r.snapshot().data).toEqual({ v: 2 })
  })

  test("invalidate([other]) marks that path stale without refetching the active route", async () => {
    let n = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        n++
        return { v: n }
      },
    })
    await r.navigate("/users/7") // n=1, active path "/users/7"
    const before = r.snapshot()
    await r.invalidate(["/users/9"]) // a different, non-active path → no active refetch
    expect(n).toBe(1) // the active loader did NOT re-run
    expect(r.snapshot()).toBe(before) // same state reference (no publish)
  })

  test("invalidate rethrows and clears pending when the active refetch fails", async () => {
    let calls = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        calls++
        if (calls > 1) throw new Error("boom")
        return { v: 1 }
      },
    })
    await r.navigate("/users/7") // calls=1 (ok)
    await expect(r.invalidate(["/users/7"])).rejects.toThrow("boom") // calls=2 → throws
    expect(r.snapshot().pending).toBe(false)
  })

  test("the keyed cache is bounded - navigating past the cap evicts without error", async () => {
    let n = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_p, m) => {
        n++
        return { id: m.params.id }
      },
    })
    for (let i = 0; i < 55; i++) await r.navigate(`/users/${i}`) // > MAX_CACHE (50) → eviction runs
    expect(n).toBe(55)
    expect(r.snapshot().data).toEqual({ id: "54" })
  })

  test("submit: a server X-Nifra-Revalidate of the active path overrides the revalidate:false opt-out", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "x-nifra-revalidate": "/users/7" },
      })) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "7" },
        path: "/users/7",
        data: { n: 0 },
        pending: false,
      },
      fetchData: async () => {
        loaderCalls++
        return { n: loaderCalls }
      },
    })
    try {
      // revalidate:false would normally skip the loader, but the server explicitly listed the active
      // path as changed - so it refetches anyway (stale data would be wrong).
      await r.submit("/users/7", new URLSearchParams({ x: "1" }), { revalidate: false })
      expect(loaderCalls).toBe(1)
      expect(r.snapshot().data).toEqual({ n: 1 })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("submit: invalid X-Nifra-Revalidate paths are dropped; valid ones honored without error", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        // "/bogus%%%" matches no manifest pattern → dropped; "/users/9" is valid → marked stale.
        headers: {
          "content-type": "application/json",
          "x-nifra-revalidate": "/bogus%%%, /users/9",
        },
      })) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial: {
        routeId: "user",
        params: { id: "7" },
        path: "/users/7",
        data: { n: 0 },
        pending: false,
      },
      fetchData: async () => {
        loaderCalls++
        return { n: loaderCalls }
      },
    })
    try {
      await r.submit("/users/7", new URLSearchParams({ x: "1" })) // default revalidate
      expect(loaderCalls).toBe(1) // active revalidated; the bogus path was dropped (no crash)
      expect(r.snapshot().data).toEqual({ n: 1 })
      expect(r.snapshot().actionData).toEqual({ ok: true })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("submit: unmatched X-Nifra-Revalidate path is dropped even when _404 status page is active", async () => {
    const realFetch = globalThis.fetch
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test stub replaces globalThis.fetch with a minimal mock
    globalThis.fetch = (async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: {
          "content-type": "application/json",
          "x-nifra-revalidate": "/missing",
        },
      })) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      statusRoutes: { 404: "_404" },
      initial: {
        routeId: "_404",
        params: {},
        path: "/missing",
        data: { n: 0 },
        pending: false,
      },
      fetchData: async () => {
        loaderCalls++
        return { n: loaderCalls }
      },
    })
    try {
      await r.submit("/update", new URLSearchParams({ x: "1" }), { revalidate: false })
      expect(loaderCalls).toBe(0)
      expect(r.snapshot().actionData).toEqual({ ok: true })
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe("fetchers (concurrent)", () => {
  const patterns = [
    { routeId: "index", pattern: "/" },
    { routeId: "user", pattern: "/users/:id" },
    { routeId: "list", pattern: "/list" },
  ]
  const initial: RouterState = {
    routeId: "index",
    params: {},
    path: "/",
    data: null,
    pending: false,
  }
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  test("fetcher(key) returns a stable instance; fetchers() lists them", () => {
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    const a = r.fetcher("a")
    expect(r.fetcher("a")).toBe(a) // same key → same instance
    const b = r.fetcher("b")
    expect(r.fetchers()).toEqual([a, b])
  })

  test("two fetchers load concurrently, each settling to its own data (no clobber)", async () => {
    const delays: Record<string, number> = { "/users/1": 40, "/users/2": 5 }
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (path) => {
        await sleep(delays[path] ?? 0)
        return { p: path }
      },
    })
    const fa = r.fetcher("a")
    const fb = r.fetcher("b")
    const pa = fa.load("/users/1") // slow
    const pb = fb.load("/users/2") // fast
    expect(fa.snapshot().pending).toBe(true)
    expect(fb.snapshot().pending).toBe(true)
    await Promise.all([pa, pb])
    expect(fa.snapshot().data).toEqual({ p: "/users/1" })
    expect(fb.snapshot().data).toEqual({ p: "/users/2" })
    expect(fa.snapshot().pending).toBe(false)
  })

  test("a fetcher load is single-flight against itself (latest dispatched wins)", async () => {
    const delays: Record<string, number> = { "/users/1": 40, "/users/2": 5 }
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (path) => {
        await sleep(delays[path] ?? 0)
        return { p: path }
      },
    })
    const f = r.fetcher("x")
    const p1 = f.load("/users/1") // token 1 (slow)
    const p2 = f.load("/users/2") // token 2 (fast) - supersedes
    await Promise.all([p1, p2])
    expect(f.snapshot().data).toEqual({ p: "/users/2" }) // the slow token-1 result was dropped
  })

  test("a fetcher load to an unmatched path is a no-op", async () => {
    let calls = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        calls++
        return {}
      },
    })
    const f = r.fetcher("x")
    await f.load("/totally/unknown")
    expect(calls).toBe(0)
    expect(f.snapshot().pending).toBe(false)
  })

  test("a fetcher load failure clears pending and rethrows", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async () => {
        throw new Error("boom")
      },
    })
    const f = r.fetcher("x")
    await expect(f.load("/list")).rejects.toThrow("boom")
    expect(f.snapshot().pending).toBe(false)
  })

  test("fetcher.submit publishes its own actionData + exposes the in-flight submission", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })) as typeof fetch
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    const f = r.fetcher("x")
    const seen: Array<ReturnType<typeof f.snapshot>> = []
    const off = f.subscribe(() => seen.push(f.snapshot()))
    const fd = new FormData()
    fd.set("text", "hi")
    try {
      await f.submit("/list", fd)
      expect(seen[0]?.pending).toBe(true)
      expect(seen[0]?.submission?.formData.get("text")).toBe("hi") // optimistic submission exposed
      expect(f.snapshot().actionData).toEqual({ ok: true })
      expect(f.snapshot().submission).toBeUndefined() // cleared on settle
      expect(f.snapshot().pending).toBe(false)
      const settled = seen.length
      off() // unsubscribe stops further notifications
      await f.load("/list")
      expect(seen.length).toBe(settled)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("fetcher.submit honors X-Nifra-Revalidate: refreshes the active route + a mounted fetcher", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "x-nifra-revalidate": "/list,/users/7" },
      })) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial: { routeId: "list", params: {}, path: "/list", data: { v: 0 }, pending: false },
      fetchData: async (path) => {
        loaderCalls++
        return { path }
      },
    })
    const viewer = r.fetcher("viewer")
    await viewer.load("/users/7") // loaderCalls=1
    const mutator = r.fetcher("mutator") // never loads → its refreshIfShowing is a no-op
    try {
      await mutator.submit("/list", new URLSearchParams({ x: "1" }))
      expect(loaderCalls).toBe(3) // active /list + viewer /users/7 both refreshed (1 + 2)
      expect(r.snapshot().data).toMatchObject({ path: "/list" }) // active refreshed
      expect(viewer.snapshot().data).toMatchObject({ path: "/users/7" }) // viewer refreshed
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a fetcher submit failure clears pending and rethrows", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) =>
      new Response("nope", { status: 500 })) as typeof fetch
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    const f = r.fetcher("x")
    try {
      await expect(f.submit("/list", new URLSearchParams())).rejects.toThrow(/500/)
      expect(f.snapshot().pending).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a fetcher submit is single-flight against itself (a superseding load drops it)", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) => {
      await sleep(40)
      return new Response(JSON.stringify({ ok: "slow" }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({ id: "loaded" }) })
    const f = r.fetcher("x")
    try {
      const pSubmit = f.submit("/list", new URLSearchParams()) // fToken 1 (slow POST)
      const pLoad = f.load("/users/7") // fToken 2 - supersedes
      await Promise.all([pSubmit, pLoad])
      expect(f.snapshot().data).toEqual({ id: "loaded" }) // the load won
      expect(f.snapshot().actionData).toBeUndefined() // the superseded submit dropped its result
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("router.submit refreshes a mounted fetcher showing a changed (non-active) route", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "x-nifra-revalidate": "/users/9" },
      })) as typeof fetch
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial: { routeId: "list", params: {}, path: "/list", data: { v: 0 }, pending: false },
      fetchData: async (path) => {
        loaderCalls++
        return { path }
      },
    })
    const viewer = r.fetcher("viewer")
    await viewer.load("/users/9") // loaderCalls=1
    try {
      await r.submit("/list", new URLSearchParams({ x: "1" })) // active /list revalidates; /users/9 → viewer
      expect(viewer.snapshot().data).toMatchObject({ path: "/users/9" }) // viewer refreshed
      expect(loaderCalls).toBe(3) // 1 (load) + active /list + viewer /users/9
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("invalidate refreshes a fetcher showing a targeted path and skips a non-matching one", async () => {
    let loaderCalls = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (path) => {
        loaderCalls++
        return { path }
      },
    })
    const showsList = r.fetcher("a")
    await showsList.load("/list") // loaderCalls=1
    const showsUser = r.fetcher("b")
    await showsUser.load("/users/7") // loaderCalls=2
    await r.invalidate(["/list"]) // only /list is targeted (active is "/", not in scope)
    expect(loaderCalls).toBe(3) // only showsList refetched
    expect(showsList.snapshot().data).toMatchObject({ path: "/list" })
  })

  test("one invalidation shares a JSON read across fetchers showing the same path", async () => {
    let reads = 0
    let revision = 1
    const r = createClientRouter({
      patterns,
      initial,
      fetch: async () => {
        reads++
        return Response.json({ revision, live: "ordinary loader data" })
      },
    })
    const readers = Array.from({ length: 8 }, (_, index) => r.fetcher(String(index)))
    await Promise.all(readers.map((reader) => reader.load("/list")))
    expect(reads).toBe(8)
    const pendingCounts: number[] = []
    const unsubscribe = r.subscribeFetchers(() => {
      pendingCounts.push(r.fetchers().filter((reader) => reader.snapshot().pending).length)
    })
    revision = 2
    r.fetchers() // cache the document epoch for this turn before counting refresh notifications
    const scheduling = spyOn(globalThis, "queueMicrotask")
    const refresh = r.invalidate(["/list"])
    const scheduled = scheduling.mock.calls.length
    scheduling.mockRestore()
    await refresh
    unsubscribe()
    expect(reads).toBe(9)
    for (const reader of readers) expect(reader.snapshot().data).toMatchObject({ revision: 2 })
    expect(readers[0]?.snapshot().data).not.toBe(readers[1]?.snapshot().data)
    expect(pendingCounts).toEqual([readers.length, 0])
    expect(scheduled).toBe(1)

    const shown = readers.map((reader) => reader.snapshot().data)
    await r.invalidate(["/list"])
    expect(reads).toBe(10)
    for (const [index, reader] of readers.entries())
      expect(reader.snapshot().data).toBe(shown[index])
  })

  test("a synchronous fetcher creation delivers any queued notification once", async () => {
    const r = createClientRouter({
      patterns,
      initial,
      fetch: async () => Response.json({ revision: 1 }),
    })
    await r.fetcher("a").load("/list")
    const pending: boolean[] = []
    const unsubscribe = r.subscribeFetchers(() => {
      pending.push(r.fetchers().some((reader) => reader.snapshot().pending))
    })
    const refreshing = r.invalidate(["/list"])
    r.fetcher("b")
    await refreshing
    unsubscribe()
    expect(pending).toEqual([true, false])
  })

  test("a follower keeps the shared wire text when it leads the next refresh", async () => {
    const wire = JSON.stringify({ revision: 2 })
    let revision = 1
    const r = createClientRouter({
      patterns,
      initial,
      fetch: async () => Response.json({ revision }),
    })
    const a = r.fetcher("a")
    const b = r.fetcher("b")
    await Promise.all([a.load("/list"), b.load("/list")])
    revision = 2
    await r.invalidate(["/list"])
    const shown = b.snapshot().data
    if (typeof shown !== "object" || shown === null) throw new Error("missing loader data")
    Reflect.set(shown, "draft", true)
    await r.invalidate(["/list"])
    expect(b.snapshot().data).toEqual({ revision: 2, draft: true })

    await a.load("/users/7")
    const parse = spyOn(JSON, "parse")
    try {
      await r.invalidate(["/list"])
      expect(parse.mock.calls.filter(([text]) => text === wire)).toHaveLength(0)
    } finally {
      parse.mockRestore()
    }
    expect(b.snapshot().data).toBe(shown)
  })

  test.each([{}, { live: {} }, { serverComponents: {} }, { boundaries: {} }])(
    "fetcher refresh shares only plain route envelopes (%j)",
    async (fields) => {
      let revision = 0
      const r = createClientRouter({
        patterns,
        initial,
        // Both fetchers first show a shareable reply, so the refresh is the one that changes shape.
        fetch: async () => {
          const data = ++revision
          return Response.json(Object.assign({ v: 1, data }, data > 2 ? fields : undefined))
        },
      })
      const a = r.fetcher("a")
      const b = r.fetcher("b")
      await Promise.all([a.load("/list"), b.load("/list")])
      await r.invalidate(["/list"])
      expect([a.snapshot().data, b.snapshot().data]).toEqual([
        3,
        Object.keys(fields).length === 0 ? 3 : 4,
      ])
    },
  )

  test.each([
    ["deferred", "application/x-ndjson", {}],
    ["live", "application/json", { live: {} }],
    ["server component", "application/json", { serverComponents: {} }],
    ["boundary", "application/json", { boundaries: {} }],
  ])(
    "fetchers showing a %s reply refresh without waiting on each other",
    async (_, type, fields) => {
      let refreshing = false
      let started = 0
      const release = Promise.withResolvers<void>()
      const r = createClientRouter({
        patterns,
        initial,
        fetch: async () => {
          if (refreshing) {
            started++
            await release.promise
          }
          return new Response(`${JSON.stringify({ v: 1, data: 1, ...fields })}\n`, {
            headers: { "content-type": type },
          })
        },
      })
      const a = r.fetcher("a")
      const b = r.fetcher("b")
      await Promise.all([a.load("/list"), b.load("/list")])
      refreshing = true
      const refresh = r.invalidate(["/list"])
      // A macrotask runs after every request that could start has, with none answered yet.
      await new Promise((resolve) => setImmediate(resolve))
      const concurrent = started
      release.resolve()
      await refresh
      expect(concurrent).toBe(2)
    },
  )

  test("a failed shared refresh settles its leader and lets the other fetcher retry", async () => {
    let reads = 0
    const r = createClientRouter({
      patterns,
      initial,
      fetch: async () =>
        ++reads === 3 ? new Response(null, { status: 500 }) : Response.json(reads),
    })
    const a = r.fetcher("a")
    const b = r.fetcher("b")
    await Promise.all([a.load("/list"), b.load("/list")])
    let failureObserved = false
    const stopWatchingLeader = a.subscribe(() => {
      if (!a.snapshot().pending) {
        queueMicrotask(() => {
          failureObserved = true
        })
      }
    })
    const states: boolean[][] = []
    const unsubscribe = r.subscribeFetchers(() => {
      states.push([a.snapshot().pending, b.snapshot().pending, failureObserved])
    })
    await r.invalidate(["/list"])
    unsubscribe()
    stopWatchingLeader()
    expect(states).toEqual([
      [true, true, false],
      [false, true, true],
      [false, false, true],
    ])
    expect(a.snapshot().data).toBe(1)
    expect(b.snapshot().data).toBe(4)
  })

  test("a superseded follower never starts its fallback refresh", async () => {
    let refreshing = false
    const leaderStarted = Promise.withResolvers<void>()
    const leaderResponse = Promise.withResolvers<Response>()
    const reads: string[] = []
    const r = createClientRouter({
      patterns,
      initial,
      fetch: async (url) => {
        reads.push(url)
        if (refreshing && url === "/list") {
          leaderStarted.resolve()
          return leaderResponse.promise
        }
        return Response.json(url)
      },
    })
    const a = r.fetcher("a")
    const b = r.fetcher("b")
    await Promise.all([a.load("/list"), b.load("/list")])
    refreshing = true
    const refresh = r.invalidate(["/list"])
    await leaderStarted.promise
    await b.load("/users/7")
    leaderResponse.resolve(new Response(null, { status: 500 }))
    await refresh
    expect(reads).toEqual(["/list", "/list", "/list", "/users/7"])
    expect(b.snapshot().data).toBe("/users/7")
  })

  test("custom fetcher refresh reads start independently", async () => {
    let refreshing = false
    let started = 0
    const release = Promise.withResolvers<void>()
    const r = createClientRouter({
      patterns,
      initial,
      fetchData: async (_path, _match, _signal, _navigation, _purpose, _hosts, read) => {
        // As a transport layered over the router's own would: the reply looks shareable.
        if (read) read.text = refreshing ? '"reloaded"' : "null"
        if (!refreshing) return null
        started++
        await release.promise
        return "reloaded"
      },
    })
    const a = r.fetcher("a")
    const b = r.fetcher("b")
    await Promise.all([a.load("/list"), b.load("/list")])
    refreshing = true
    const refresh = r.invalidate(["/list"])
    // A gated transport lets us check concurrency before either read completes.
    const concurrent = started
    release.resolve()
    await refresh
    expect(concurrent).toBe(2)
    expect(a.snapshot().data).toBe("reloaded")
    expect(b.snapshot().data).toBe("reloaded")
  })

  test("an invalidate refetch superseded by a navigation drops its result", async () => {
    const delays: Record<string, number> = { "/list": 40, "/users/7": 5 }
    const r = createClientRouter({
      patterns,
      initial: { routeId: "list", params: {}, path: "/list", data: { v: 0 }, pending: false },
      fetchData: async (path) => {
        await sleep(delays[path] ?? 0)
        return { path }
      },
    })
    const pInval = r.invalidate(["/list"]) // refetchActive /list (slow, token 1)
    const pNav = r.navigate("/users/7") // token 2 - supersedes
    await Promise.all([pInval, pNav])
    expect(r.snapshot().path).toBe("/users/7") // the navigation won
    expect(r.snapshot().data).toEqual({ path: "/users/7" })
  })

  test("subscribeFetchers fires on creation + change; unsubscribe stops it", async () => {
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({ ok: 1 }) })
    let fires = 0
    const unsub = r.subscribeFetchers(() => {
      fires++
    })
    const f = r.fetcher("x") // creation fires
    expect(fires).toBe(1)
    await f.load("/list") // pending + settle fire
    expect(fires).toBeGreaterThan(1)
    const snapshot = fires
    unsub()
    await r.fetcher("y").load("/list") // unsubscribed → no more fires
    expect(fires).toBe(snapshot)
  })

  test("a fetcher submit's targeted refresh is best-effort - a failing cross-refresh won't fail it", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "x-nifra-revalidate": "/list,/users/7" },
      })) as typeof fetch
    let calls = 0
    const r = createClientRouter({
      patterns,
      initial: { routeId: "list", params: {}, path: "/list", data: { v: 0 }, pending: false },
      fetchData: async () => {
        calls++
        if (calls > 1) throw new Error("refresh-fail") // every refresh after the first load fails
        return { ok: 1 }
      },
    })
    const viewer = r.fetcher("viewer")
    await viewer.load("/users/7") // calls=1 (ok)
    const mutator = r.fetcher("mutator")
    try {
      // The header triggers refreshes of the active route + the viewer; both fetchData calls throw,
      // but those are swallowed (best-effort) so the submit itself still resolves successfully.
      await mutator.submit("/list", new URLSearchParams())
      expect(mutator.snapshot().actionData).toEqual({ ok: true })
      expect(mutator.snapshot().pending).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("two fetchers submit concurrently, each pending then settling to its own actionData", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: string, _i?: RequestInit) => {
      await sleep(40)
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" }, // no revalidate header → no cross-refresh
      })
    }) as typeof fetch
    const r = createClientRouter({ patterns, initial, fetchData: async () => ({}) })
    const fa = r.fetcher("a")
    const fb = r.fetcher("b")
    try {
      const pa = fa.submit("/list", new URLSearchParams())
      const pb = fb.submit("/list", new URLSearchParams())
      expect(fa.snapshot().pending).toBe(true) // both in flight at once - independent state machines
      expect(fb.snapshot().pending).toBe(true)
      await Promise.all([pa, pb])
      expect(fa.snapshot().actionData).toEqual({ ok: true })
      expect(fb.snapshot().actionData).toEqual({ ok: true })
      expect(fa.snapshot().pending).toBe(false)
      expect(fb.snapshot().pending).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe("a page whose holes are hosts a partially prerendered document filled", () => {
  test("an action's revalidation and an invalidation reload them as fills; a navigation does not", async () => {
    const sent: unknown[] = []
    const hosts = {
      cart: {
        name: "cart",
        mode: "dynamic" as const,
        status: "pending" as const,
        ppr: true as const,
      },
    }
    const r = createClientRouter({
      patterns: [{ routeId: "p", pattern: "/p/:id" }],
      initial: {
        routeId: "p",
        params: { id: "1" },
        path: "/p/1",
        data: null,
        pending: false,
        boundaries: hosts,
      },
      fetchData: async (_path, _match, _signal, _navigation, _purpose, names) => {
        sent.push(names)
        return { v: 1, data: null, boundaries: hosts }
      },
    })
    const spy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () =>
          new Response(JSON.stringify({ added: true }), {
            headers: { "content-type": "application/json" },
          }),
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      await r.submit("/p/1", new URLSearchParams({ op: "add" }))
      await r.invalidate()
      await r.navigate("/p/2")
    } finally {
      spy.mockRestore()
    }
    expect(sent).toEqual([["cart"], ["cart"], undefined])
  })
})

describe("a navigation a newer one supersedes", () => {
  const patterns = [
    { routeId: "home", pattern: "/" },
    { routeId: "list", pattern: "/list/:id" },
  ]
  const initial = { routeId: "home", params: {}, path: "/", data: null, pending: false }

  test("settles quietly when the newer one aborts its request", async () => {
    const answers = new Map<string, () => void>()
    const router = createClientRouter({
      patterns,
      initial,
      fetchData: (path, _match, signal) =>
        new Promise((resolve, reject) => {
          answers.set(path, () => resolve({ path }))
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
    })
    const first = router.navigate("/list/1")
    while (!answers.has("/list/1")) await Bun.sleep(1)
    const second = router.navigate("/list/2")
    await expect(first).resolves.toBeUndefined()
    while (!answers.has("/list/2")) await Bun.sleep(1)
    answers.get("/list/2")?.()
    await second
    expect(router.snapshot().path).toBe("/list/2")
  })

  test("drops a swap it holds for the presenter, which runs the newer one's", async () => {
    const swaps: Array<() => void> = []
    setPresenter((swap) => {
      swaps.push(swap)
      return Promise.resolve()
    })
    try {
      const router = createClientRouter({
        patterns,
        initial,
        fetchData: async (path) => ({ path }),
      })
      await router.navigate("/list/1")
      // Loaded, but not shown until the presenter runs the swap.
      expect(router.snapshot()).toEqual({ ...initial, pending: true, pendingPath: "/list/1" })
      await router.navigate("/list/2")
      for (const swap of swaps) swap()
      expect(router.snapshot().path).toBe("/list/2")
      expect(router.snapshot().data).toEqual({ path: "/list/2" })
      expect(router.snapshot().pending).toBe(false)
    } finally {
      setPresenter(undefined)
    }
  })
})

const turns = async () => {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve()
}

const userPatterns = [
  { routeId: "index", pattern: "/" },
  { routeId: "user", pattern: "/users/:id" },
]
const atIndex: RouterState = {
  routeId: "index",
  params: {},
  path: "/",
  data: null,
  pending: false,
}

// Every call is answered at once with its own number, unless `hold` names it.
function numbered(hold: Readonly<Record<number, PromiseWithResolvers<void>>> = {}) {
  const calls: { path: string; signal: AbortSignal | undefined }[] = []
  const fetchData = async (path: string, _match: unknown, signal?: AbortSignal) => {
    const call = calls.push({ path, signal })
    await hold[call]?.promise
    return { call }
  }
  return { calls, fetchData }
}

const deferred = () => Promise.withResolvers<void>()

describe("a click that joined a prefetch", () => {
  const withTimers = async (run: () => Promise<void>) => {
    jest.useFakeTimers()
    try {
      await run()
    } finally {
      jest.useRealTimers()
    }
  }

  test("superseding it cancels the second request it started", async () => {
    const held = { 1: deferred(), 2: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    await withTimers(async () => {
      void r.prefetch("/users/7")
      const first = r.navigate("/users/7")
      await turns()
      jest.advanceTimersByTime(3_000)
      await turns()
      const next = r.navigate("/users/8")
      await Promise.all([first, next])
      expect(calls[1]?.signal?.aborted).toBe(true)
    })
    held[1].resolve()
    held[2].resolve()
  }, 1000)

  test("one superseded while its module loaded does not wait for the prefetch", async () => {
    const module = deferred()
    const held = { 1: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData,
      loadModule: (routeId) => (routeId === "user" ? module.promise : Promise.resolve()),
    })
    void r.prefetch("/users/7")
    const first = r.navigate("/users/7")
    const next = r.navigate("/")
    module.resolve()
    await Promise.all([first, next])
    await turns()
    expect(calls.map((c) => c.path)).toEqual(["/users/7", "/"])
    held[1].resolve()
  }, 1000)

  test("a prefetch answering in time leaves no second request behind", async () => {
    const held = { 1: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    await withTimers(async () => {
      void r.prefetch("/users/7")
      const navigation = r.navigate("/users/7")
      await turns()
      held[1].resolve()
      await navigation
      jest.advanceTimersByTime(10_000)
      await turns()
      expect(calls.length).toBe(1)
    })
  }, 1000)

  test("a prefetch that fails is followed by the navigation's own request", async () => {
    const held = { 1: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    void r.prefetch("/users/7")
    const navigation = r.navigate("/users/7")
    await turns()
    held[1].reject(new Error("offline"))
    await navigation
    expect(calls.length).toBe(2)
    expect(r.snapshot().data).toEqual({ call: 2 })
  }, 1000)

  test("the stalled prefetch it gave up on takes nothing warmed after it", async () => {
    const held = { 1: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    await withTimers(async () => {
      void r.prefetch("/users/7")
      const navigation = r.navigate("/users/7")
      await turns()
      jest.advanceTimersByTime(3_000)
      await navigation
      // The stalled one left the cache with the click, so warming the path asks again.
      await r.prefetch("/users/7")
      expect(calls.length).toBe(3)
      held[1].resolve()
      await turns()
      await r.navigate("/")
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ call: 3 })
      expect(calls.length).toBe(4)
    })
  }, 1000)

  test("it does not drop a newer prefetch of the same path when it settles", async () => {
    const held = { 1: deferred(), 2: deferred(), 3: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    await withTimers(async () => {
      void r.prefetch("/users/7")
      const navigation = r.navigate("/users/7")
      await turns()
      jest.advanceTimersByTime(3_000)
      await turns()
      await r.invalidate(["/users/7"])
      const newer = r.prefetch("/users/7")
      await turns()
      held[2].resolve()
      await navigation
      held[3].resolve()
      await newer
      await r.navigate("/")
      await r.navigate("/users/7")
      expect(r.snapshot().data).toEqual({ call: 3 })
      expect(calls.length).toBe(4)
    })
    held[1].resolve()
  }, 1000)
})

describe("a second request that fails beside a stalled prefetch", () => {
  const setup = () => {
    const stalled = deferred()
    let fetches = 0
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async () => {
        const call = ++fetches
        if (call === 1) await stalled.promise
        else if (call === 2) throw new Error("offline")
        return { call }
      },
    })
    return { r, stalled, count: () => fetches }
  }
  const joined = async (
    run: (settled: () => unknown, stalled: PromiseWithResolvers<void>) => Promise<void>,
  ) => {
    const built = setup()
    jest.useFakeTimers()
    try {
      void built.r.prefetch("/users/7")
      let outcome: unknown
      const navigation = built.r.navigate("/users/7").then(
        () => {
          outcome = "arrived"
        },
        (error: unknown) => {
          outcome = error
        },
      )
      await turns()
      jest.advanceTimersByTime(3_000)
      await turns()
      expect(outcome).toBeUndefined()
      await run(() => outcome, built.stalled)
      await navigation
    } finally {
      jest.useRealTimers()
      built.stalled.resolve()
    }
    return built
  }

  test("leaves the prefetch to answer", async () => {
    const built = await joined(async (_settled, stalled) => {
      stalled.resolve()
    })
    expect(built.count()).toBe(2)
    expect(built.r.snapshot().data).toEqual({ call: 1 })
  }, 1000)

  test("is the navigation's error once the prefetch has had 3 s more", async () => {
    await joined(async (settled) => {
      jest.advanceTimersByTime(2_999)
      await turns()
      expect(settled()).toBeUndefined()
      jest.advanceTimersByTime(1)
      await turns()
      expect(settled()).toMatchObject({ message: "offline" })
    })
  }, 1000)
})

describe("a second request that fails after the prefetch answered", () => {
  test("leaves no timer behind", async () => {
    const held = { 1: deferred(), 2: deferred() }
    const { fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    jest.useFakeTimers()
    try {
      void r.prefetch("/users/7")
      const navigation = r.navigate("/users/7")
      await turns()
      jest.advanceTimersByTime(3_000)
      await turns()
      held[1].resolve()
      await navigation
      held[2].reject(new Error("offline"))
      await turns()
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  }, 1000)
})

describe("a prefetch that never answers", () => {
  test("is cancelled after 30 s, and gives its slot back", async () => {
    const signals: AbortSignal[] = []
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: (_path, _match, signal) =>
        new Promise((_resolve, reject) => {
          if (signal === undefined) return
          signals.push(signal)
          signal.addEventListener("abort", () => reject(signal.reason))
        }),
    })
    jest.useFakeTimers()
    try {
      for (let i = 0; i < 10; i++) void r.prefetch(`/users/${i}`)
      await turns()
      void r.prefetch("/users/more")
      await turns()
      expect(signals.length).toBe(10)
      jest.advanceTimersByTime(30_000)
      await turns()
      expect(signals.every((signal) => signal.aborted)).toBe(true)
      void r.prefetch("/users/more")
      await turns()
      expect(signals.length).toBe(11)
      jest.advanceTimersByTime(30_000)
    } finally {
      jest.useRealTimers()
    }
  }, 1000)

  test("is not cancelled once it has answered", async () => {
    const signals: (AbortSignal | undefined)[] = []
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async (_path, _match, signal) => {
        signals.push(signal)
        return {}
      },
    })
    jest.useFakeTimers()
    try {
      await r.prefetch("/users/7")
      jest.advanceTimersByTime(60_000)
      expect(signals[0]?.aborted).toBe(false)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe("which warmed or running request a load uses", () => {
  const serverRoute = { patterns: userPatterns, initial: atIndex, serverLoaderRoutes: ["user"] }

  test("a server-loader navigation asks once, and not at all when warmed", async () => {
    const { calls, fetchData } = numbered()
    const r = createClientRouter({ ...serverRoute, fetchData })
    await r.navigate("/users/7")
    expect(calls.length).toBe(1)
    await r.prefetch("/users/8")
    await r.navigate("/users/8")
    expect(calls.length).toBe(2)
  })

  test("a server-loader navigation shares a prefetch still running", async () => {
    const held = { 1: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ ...serverRoute, fetchData })
    void r.prefetch("/users/7")
    const navigation = r.navigate("/users/7")
    await turns()
    expect(calls.length).toBe(1)
    held[1].resolve()
    await navigation
  })

  for (const state of ["ready", "still running"]) {
    test(`a superseded click leaves a prefetch ${state} for the click that replaced it`, async () => {
      const module = deferred()
      const held = { 1: deferred() }
      const { calls, fetchData } = numbered(state === "ready" ? {} : held)
      const r = createClientRouter({
        patterns: userPatterns,
        initial: atIndex,
        fetchData,
        loadModule: () => module.promise,
      })
      const warming = r.prefetch("/users/7")
      const first = r.navigate("/users/7")
      const second = r.navigate("/users/7")
      if (state === "ready") {
        module.resolve()
        await warming
      } else {
        await turns()
        module.resolve()
        await turns()
        held[1].resolve()
      }
      await Promise.all([first, second])
      expect(calls.length).toBe(1)
      expect(r.snapshot().data).toEqual({ call: 1 })
    }, 1000)
  }

  test("a ready copy is taken as the module arrives, ahead of an invalidation then", async () => {
    const module = deferred()
    const { calls, fetchData } = numbered()
    let gated = false
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData,
      loadModule: () => (gated ? module.promise : Promise.resolve()),
    })
    await r.prefetch("/users/7")
    gated = true
    const navigation = r.navigate("/users/7")
    await turns()
    // Runs in the microtask after the router's own continuation on the module.
    const invalidated = module.promise.then(() => r.invalidate(["/users/7"]))
    module.resolve()
    await Promise.all([navigation, invalidated])
    expect(calls.length).toBe(1)
  })

  test("a route without a server loader asks only once its module has loaded", async () => {
    const module = deferred()
    const { calls, fetchData } = numbered()
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData,
      loadModule: () => module.promise,
    })
    const navigation = r.navigate("/users/7")
    await turns()
    expect(calls.length).toBe(0)
    module.resolve()
    await navigation
    expect(calls.length).toBe(1)
  })

  test("a request failing before the module loads is the navigation's error, handled once", async () => {
    const module = deferred()
    const r = createClientRouter({
      ...serverRoute,
      fetchData: async () => {
        throw new Error("offline")
      },
      loadModule: () => module.promise,
    })
    const navigation = r.navigate("/users/7").catch((error: unknown) => error)
    // A macrotask, so a rejection nothing observes would be reported.
    await new Promise((resolve) => setImmediate(resolve))
    module.resolve()
    expect(await navigation).toMatchObject({ message: "offline" })
    expect(r.snapshot().pending).toBe(false)
  })

  test("a client loader that never asks the server still consumes the warmed copy", async () => {
    const { calls, fetchData } = numbered()
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData,
      routeHooks: { user: { clientLoader: async () => "client" } },
    })
    await r.prefetch("/users/7")
    await r.navigate("/users/7")
    await r.prefetch("/users/7")
    expect(calls.length).toBe(2)
  })

  test("a client loader gets a prefetch that finished while it ran", async () => {
    const { calls, fetchData } = numbered()
    let r: ReturnType<typeof createClientRouter> | undefined
    // A router outlives its test and reloads on a later identity change: stop warming then.
    let live = true
    r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData,
      routeHooks: {
        user: {
          clientLoader: async ({ url, serverLoader }) => {
            if (live) await r?.prefetch(url)
            return serverLoader()
          },
        },
      },
    })
    await r.navigate("/users/7")
    expect(calls.length).toBe(1)
    expect(r.snapshot().data).toEqual({ call: 1 })
    live = false
  })

  // An action's redirect is read after the action: nothing warmed or running may answer it.
  const redirected = async (run: () => Promise<void>) => {
    const spy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => new Response(null, { headers: { "x-nifra-redirect": "/users/7" } }),
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      await run()
    } finally {
      spy.mockRestore()
    }
  }

  test("an action's redirect does not join a prefetch started for its target", async () => {
    const module = deferred()
    const held = { 2: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({
      ...serverRoute,
      fetchData,
      loadModule: (routeId) => (routeId === "user" ? module.promise : Promise.resolve()),
    })
    let warmed = false
    r.subscribe(() => {
      if (warmed || r.snapshot().pendingPath !== "/users/7") return
      warmed = true
      void r.prefetch("/users/7")
    })
    await redirected(async () => {
      const submitted = r.submit("/", new URLSearchParams())
      await new Promise((resolve) => setImmediate(resolve))
      // The redirect's own request is out before its module is.
      expect(calls.length).toBe(2)
      module.resolve()
      await submitted
    })
    expect(r.snapshot().path).toBe("/users/7")
    held[2].resolve()
  }, 1000)

  test("an action's redirect does not use a copy warmed for its target", async () => {
    for (const hook of [false, true]) {
      const module = deferred()
      const { calls, fetchData } = numbered()
      let loads = 0
      let live = true
      let r: ReturnType<typeof createClientRouter> | undefined
      r = createClientRouter({
        patterns: userPatterns,
        initial: atIndex,
        fetchData,
        loadModule: (routeId) =>
          routeId === "user" && ++loads === 1 ? module.promise : Promise.resolve(),
        routeHooks: hook
          ? {
              user: {
                clientLoader: async ({ url, serverLoader }) => {
                  if (live) await r?.prefetch(url)
                  return serverLoader()
                },
              },
            }
          : {},
      })
      let warming: Promise<void> | undefined
      r.subscribe(() => {
        if (hook || warming !== undefined || r?.snapshot().pendingPath !== "/users/7") return
        warming = r.prefetch("/users/7")
      })
      await redirected(async () => {
        const submitted = r?.submit("/", new URLSearchParams())
        await turns()
        await warming
        module.resolve()
        await submitted
      })
      expect(calls.length).toBe(2)
      expect(r.snapshot().data).toEqual({ call: 2 })
      live = false
    }
  })
})

describe("a route whose prefetch was unusable", () => {
  test("is joined again once one of its prefetches is usable", async () => {
    const realFetch = globalThis.fetch
    const held = deferred()
    const calls: string[] = []
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router calls it with (url, init) only.
    globalThis.fetch = (async (url: string) => {
      calls.push(url)
      if (url.endsWith("/users/9")) await held.promise
      const cart = { name: "cart", mode: "dynamic", status: "pending", ppr: true }
      const boundaries = url.endsWith("/users/7") ? { boundaries: { cart } } : {}
      return new Response(JSON.stringify({ v: 1, data: {}, ...boundaries }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns: userPatterns, initial: atIndex })
      await r.prefetch("/users/7")
      await r.prefetch("/users/8")
      const warming = r.prefetch("/users/9")
      const navigation = r.navigate("/users/9")
      await turns()
      held.resolve()
      await Promise.all([warming, navigation])
      expect(calls.filter((url) => url.endsWith("/users/9")).length).toBe(1)
    } finally {
      held.resolve()
      globalThis.fetch = realFetch
    }
  }, 1000)
})

describe("a prefetch dropped before it answered", () => {
  test("does not make its route unjoinable", async () => {
    const realFetch = globalThis.fetch
    const held = deferred()
    const calls: string[] = []
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a fetch stub; the router calls it with (url, init) only.
    globalThis.fetch = (async (url: string) => {
      calls.push(url)
      if (!url.endsWith("/users/8")) await held.promise
      const cart = { name: "cart", mode: "dynamic", status: "pending", ppr: true }
      const boundaries = url.endsWith("/users/7") ? { boundaries: { cart } } : {}
      return new Response(JSON.stringify({ v: 1, data: {}, ...boundaries }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const r = createClientRouter({ patterns: userPatterns, initial: atIndex })
      const warming = r.prefetch("/users/7")
      await turns()
      await r.invalidate(["/users/7"])
      held.resolve()
      await warming
      calls.length = 0
      held.resolve()
      const next = r.prefetch("/users/9")
      const navigation = r.navigate("/users/9")
      await Promise.all([next, navigation])
      expect(calls.filter((url) => url.endsWith("/users/9")).length).toBe(1)
    } finally {
      held.resolve()
      globalThis.fetch = realFetch
    }
  }, 1000)
})

describe("the prefetch cache", () => {
  test("a copy is used up to 30 seconds old, not at 30", async () => {
    const { calls, fetchData } = numbered()
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    const start = Date.now()
    try {
      setSystemTime(new Date(start))
      await r.prefetch("/users/7")
      setSystemTime(new Date(start + 30_000))
      await r.navigate("/users/7")
      expect(calls.length).toBe(2)
    } finally {
      setSystemTime()
    }
  })

  test("a stale copy warmed again is the newest, not the next evicted", async () => {
    const { calls, fetchData } = numbered()
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    const start = Date.now()
    try {
      setSystemTime(new Date(start))
      await r.prefetch("/users/a")
      setSystemTime(new Date(start + 20_000))
      await r.prefetch("/users/b")
      setSystemTime(new Date(start + 31_000))
      await r.prefetch("/users/a")
      for (let i = 0; i < 9; i++) await r.prefetch(`/users/${i}`)
      const before = calls.length
      await r.navigate("/users/a")
      expect(calls.length).toBe(before)
    } finally {
      setSystemTime()
    }
  })

  test("only ten run at once", async () => {
    const gate = deferred()
    let fetches = 0
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async () => {
        fetches++
        await gate.promise
        return {}
      },
    })
    const warming = Array.from({ length: 12 }, (_, i) => r.prefetch(`/users/${i}`))
    await turns()
    expect(fetches).toBe(10)
    gate.resolve()
    await Promise.all(warming)
  })

  test("eviction passes over a request still running", async () => {
    const held = { 1: deferred() }
    const { calls, fetchData } = numbered(held)
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    const running = r.prefetch("/users/slow")
    for (let i = 0; i < 10; i++) await r.prefetch(`/users/${i}`)
    const again = r.prefetch("/users/slow")
    await turns()
    expect(calls.length).toBe(11)
    held[1].resolve()
    await Promise.all([running, again])
  })

  test("a failed prefetch can be asked again", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async () => {
        fetches++
        throw new Error("offline")
      },
    })
    await r.prefetch("/users/7")
    await r.prefetch("/users/7")
    expect(fetches).toBe(2)
  })

  test("invalidating a path drops its warmed copy", async () => {
    const { calls, fetchData } = numbered()
    const r = createClientRouter({ patterns: userPatterns, initial: atIndex, fetchData })
    await r.prefetch("/users/7")
    await r.invalidate(["/users/7"])
    await r.navigate("/users/7")
    expect(calls.length).toBe(2)
  })
})

describe("the paths an unscoped invalidate refreshes", () => {
  const setup = () => {
    const { calls, fetchData } = numbered()
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData,
      searchClientKeys: { user: ["tab"] },
    })
    const refreshed = async () => {
      const before = calls.length
      await r.invalidate()
      return calls.slice(before).map((c) => c.path)
    }
    const visit = async (from: number, to: number) => {
      for (let i = from; i < to; i++) await r.navigate(`/users/${i}`)
    }
    return { r, refreshed, visit }
  }

  test("includes what a fetcher shows", async () => {
    const { r, refreshed } = setup()
    await r.fetcher("a").load("/users/a")
    await r.navigate("/")
    expect(await refreshed()).toContain("/users/a")
  })

  test("holds the newest 50, and a path loaded again takes no one's place", async () => {
    const { r, refreshed, visit } = setup()
    await r.fetcher("a").load("/users/a")
    // Never loaded: naming it in an invalidation must not take a place.
    await r.invalidate(["/users/ghost"])
    await visit(0, 48)
    await r.navigate("/")
    await r.navigate("/users/47")
    expect(await refreshed()).toContain("/users/a")
  })

  test("drops the oldest past 50", async () => {
    const { r, refreshed, visit } = setup()
    await r.fetcher("a").load("/users/a")
    await visit(0, 50)
    expect(await refreshed()).not.toContain("/users/a")
  })

  test("counts a URL reached by a client-only search change", async () => {
    const { r, refreshed, visit } = setup()
    await r.fetcher("a").load("/users/a")
    await visit(0, 48)
    await r.navigate("/users/47?tab=b")
    await r.navigate("/users/48")
    expect(await refreshed()).not.toContain("/users/a")
  })

  test("leaves out a page that came back with server components", async () => {
    let components = false
    const paths: string[] = []
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async (path) => {
        paths.push(path)
        return components ? { v: 1, data: null, serverComponents: {} } : { v: 1, data: null }
      },
    })
    await r.fetcher("a").load("/users/a")
    components = true
    await r.navigate("/users/a")
    await r.navigate("/")
    const before = paths.length
    await r.invalidate()
    expect(paths.slice(before)).not.toContain("/users/a")
  })
})

test("a failed submit publishes the page it reverted to", async () => {
  const spy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => new Response(null, { status: 500 }), {
      preconnect: globalThis.fetch.preconnect,
    }),
  )
  try {
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async () => ({}),
    })
    const published: boolean[] = []
    r.subscribe(() => published.push(r.snapshot().pending))
    await r.submit("/", new URLSearchParams()).catch(() => {})
    expect(published.at(-1)).toBe(false)
  } finally {
    spy.mockRestore()
  }
})

test("a successful submit publishes what the action answered", async () => {
  const spy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json({ saved: true }), {
      preconnect: globalThis.fetch.preconnect,
    }),
  )
  try {
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async () => ({}),
    })
    let published = r.snapshot()
    r.subscribe(() => {
      published = r.snapshot()
    })
    await r.submit("/", new URLSearchParams())
    expect(published.actionData).toEqual({ saved: true })
    expect(published.pending).toBe(false)
  } finally {
    spy.mockRestore()
  }
})

describe("router mutation boundary edges", () => {
  test("unscoped invalidate drops prefetched cache and fetcher notifies direct subscribers on load/submit", async () => {
    const calls: string[] = []
    const r = createClientRouter({
      patterns: userPatterns,
      initial: atIndex,
      fetchData: async (path) => {
        calls.push(path)
        return { v: 1, data: { path } }
      },
    })
    await r.prefetch("/users/7")
    await r.invalidate()
    const beforeNav = calls.length
    await r.navigate("/users/7")
    expect(calls.slice(beforeNav)).toContain("/users/7")

    const f = r.fetcher("f1")
    const events: boolean[] = []
    const unsub = f.subscribe(() => events.push(f.snapshot().pending))
    await f.load("/users/8")
    expect(events).toEqual([true, false])

    const spy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-nifra-revalidate": "/users/8, , /unknown, /about",
            },
          }),
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      await f.submit("/users/8", new URLSearchParams({ a: "1" }))
      expect(events.length).toBeGreaterThan(2)
    } finally {
      spy.mockRestore()
      unsub()
    }
  })

  test("interceptionFor rejects invalid or >2048 patterns and allows exact 2048-char patterns", async () => {
    const p2048 = `/${"a".repeat(2047)}`
    const p2049 = `/${"a".repeat(2048)}`
    const hooks = {
      index: {
        boundaries: [
          { name: "b-bad", mode: { intercept: "no-slash" } },
          { name: "b-over", mode: { intercept: p2049 } },
          { name: "b-max", mode: { intercept: p2048 } },
        ],
      },
    }
    const initBoundaries = {
      "b-bad": { name: "b-bad", mode: { intercept: "no-slash" }, status: "unresolved" as const },
      "b-over": { name: "b-over", mode: { intercept: p2049 }, status: "unresolved" as const },
      "b-max": { name: "b-max", mode: { intercept: p2048 }, status: "unresolved" as const },
    }
    const r = createClientRouter({
      patterns: [
        { routeId: "index", pattern: "/" },
        { routeId: "max", pattern: p2048 },
        { routeId: "over", pattern: p2049 },
        { routeId: "other", pattern: "/no-slash" },
      ],
      initial: { ...atIndex, boundaries: initBoundaries },
      routeHooks: hooks,
      fetchData: async () => ({ v: 1, data: {} }),
    })
    await r.navigate(p2049)
    expect(r.snapshot().intercepted).toBeUndefined()
    const r2 = createClientRouter({
      patterns: [
        { routeId: "index", pattern: "/" },
        { routeId: "max", pattern: p2048 },
      ],
      initial: { ...atIndex, boundaries: initBoundaries },
      routeHooks: hooks,
      fetchData: async () => ({ v: 1, data: {} }),
    })
    await r2.navigate(p2048)
    expect(r2.snapshot().intercepted?.boundary).toBe("b-max")

    const match = createMatcher([{ routeId: "index", pattern: "/" }])
    expect(match("not-leading-slash")).toBeNull()
  })

  test("prerendered _data.json URL trims multiple trailing slashes", async () => {
    const urls: string[] = []
    const prev = Reflect.get(globalThis, "__NIFRA_PRERENDERED__")
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", ["/about///"])
    const spy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: RequestInfo | URL) => {
          urls.push(String(input))
          return Response.json({ ok: true })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    try {
      const r = createClientRouter({
        patterns: [
          { routeId: "index", pattern: "/" },
          { routeId: "wild", pattern: "/*" },
        ],
        initial: atIndex,
      })
      await r.navigate("/about///")
      expect(urls.some((u) => u.endsWith("/about/_data.json"))).toBe(true)
    } finally {
      spy.mockRestore()
      Reflect.set(globalThis, "__NIFRA_PRERENDERED__", prev)
    }
  })
})

describe("router mutation boundaries", () => {
  const mPatterns = [
    { routeId: "index", pattern: "/" },
    { routeId: "about", pattern: "/about" },
    { routeId: "user", pattern: "/users/:id" },
    { routeId: "_404", pattern: "/404" },
  ]
  const mInitial = (
    routeId: string,
    path: string,
    extra: Partial<RouterState> = {},
  ): RouterState => ({
    routeId,
    params: {},
    path,
    data: { from: path },
    layoutData: [{ layout: "root" }],
    pending: false,
    ...extra,
  })
  const stubGlobalFetch = (
    impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  ) =>
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(impl, { preconnect: globalThis.fetch.preconnect }),
    )

  test("prefetch loads with the prefetch purpose", async () => {
    const purposes: unknown[] = []
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      fetchData: async (_p, m, _s, _n, purpose) => {
        purposes.push(purpose)
        return { id: m.params.id ?? "" }
      },
    })
    await r.prefetch("/users/1")
    expect(purposes).toEqual(["prefetch"])
  })

  test("a client-only search change from a query-less path does not refetch", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("about", "/about"),
      searchClientKeys: { about: ["tab"] },
      fetchData: async () => {
        fetches++
        return { id: "x" }
      },
    })
    await r.navigate("/about?tab=2")
    expect(fetches).toBe(0)
    expect(r.snapshot().path).toBe("/about?tab=2")
    expect(r.snapshot().pending).toBe(false)
  })

  test("a fragment-only change with no route slots loads like any navigation", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("user", "/users/1"),
      fetchData: async () => {
        fetches++
        return { id: "1" }
      },
    })
    await r.navigate("/users/1#bio")
    expect(fetches).toBe(1)
    expect(r.snapshot().path).toBe("/users/1#bio")
    expect(r.snapshot().pending).toBe(false)
  })

  test("the static prerendered fetch carries the navigation signal", async () => {
    const prev = Reflect.get(globalThis, "__NIFRA_PRERENDERED__")
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", ["/users/9"])
    let signalSeen: unknown
    const spy = stubGlobalFetch(async (_url, init) => {
      signalSeen = init?.signal
      return new Response(JSON.stringify({ id: "static" }), {
        headers: { "content-type": "application/json" },
      })
    })
    try {
      const r = createClientRouter({ patterns: mPatterns, initial: mInitial("index", "/") })
      await r.navigate("/users/9")
      expect(signalSeen).toBeInstanceOf(AbortSignal)
      expect(r.snapshot().data).toEqual({ id: "static" })
    } finally {
      spy.mockRestore()
      Reflect.set(globalThis, "__NIFRA_PRERENDERED__", prev)
    }
  })

  test("a failed prerendered-list fetch falls back to the dynamic path", async () => {
    const prev = Reflect.get(globalThis, "__NIFRA_PRERENDERED__")
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", "https://example.com/prerendered.json")
    const urls: string[] = []
    const spy = stubGlobalFetch(async (url) => {
      const u = String(url)
      urls.push(u)
      if (u.includes("prerendered.json"))
        return new Response('["/users/9"]', {
          status: 404,
          headers: { "content-type": "application/json" },
        })
      if (u.includes("_data.json"))
        return new Response(JSON.stringify({ from: "static" }), {
          headers: { "content-type": "application/json" },
        })
      return new Response(JSON.stringify({ from: "dynamic" }), {
        headers: { "content-type": "application/json" },
      })
    })
    try {
      const r = createClientRouter({ patterns: mPatterns, initial: mInitial("index", "/") })
      await r.navigate("/users/9")
      expect(r.snapshot().data).toEqual({ from: "dynamic" })
      expect(urls.some((u) => u.includes("_data.json"))).toBe(false)
    } finally {
      spy.mockRestore()
      Reflect.set(globalThis, "__NIFRA_PRERENDERED__", prev)
    }
  })

  test("a 204 action answer carries no action data, whatever its body says", async () => {
    const spy = stubGlobalFetch(async () => {
      const res = new Response(null, {
        status: 204,
        headers: { "content-type": "application/json" },
      })
      Object.defineProperty(res, "text", { value: async () => '{"saved":true}' })
      return res
    })
    try {
      const r = createClientRouter({ patterns: mPatterns, initial: mInitial("index", "/") })
      await r.submit("/", "raw", { revalidate: false })
      expect(r.snapshot().actionData).toBeUndefined()
      const f = r.fetcher("k")
      await f.submit("/", "raw")
      expect(f.snapshot().actionData).toBeUndefined()
      expect(f.snapshot().data).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })

  test("a client loader cannot overwrite a terminal status answer", async () => {
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      statusRoutes: { 404: "_404" },
      routeHooks: {
        user: {
          clientLoader: async ({ serverLoader }) => {
            await serverLoader()
            return "client"
          },
        },
      },
      fetchData: async () => ({ v: 1, status: 404, data: "srv404" }),
    })
    await r.navigate("/users/1")
    expect(r.snapshot().routeId).toBe("_404")
    expect(r.snapshot().data).toBeNull()
  })

  test("a client loader enriching a normal answer keeps its layout data", async () => {
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      routeHooks: {
        user: {
          clientLoader: async ({ serverLoader }) => {
            await serverLoader()
            return "client"
          },
        },
      },
      fetchData: async () => ({ v: 1, data: "server", layoutData: ["L1"] }),
    })
    await r.navigate("/users/1")
    expect(r.snapshot().data).toBe("client")
    expect(r.snapshot().layoutData).toEqual(["L1"])
  })

  test("invalidate with paths keeps other prefetches; invalidate-all drops them", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      fetchData: async (_p, m) => {
        fetches++
        return { id: m.params.id ?? "" }
      },
    })
    await r.prefetch("/users/1")
    await r.invalidate(["/users/2"])
    await r.navigate("/users/1")
    expect(fetches).toBe(1)
    await r.prefetch("/users/3")
    const before = fetches
    await r.invalidate()
    await r.navigate("/users/3")
    expect(fetches).toBeGreaterThan(before)
  })

  test("a submit reloads the page without its module and without hole hosts", async () => {
    const spy = stubGlobalFetch(
      async () =>
        new Response(JSON.stringify({ saved: true }), {
          headers: { "content-type": "application/json" },
        }),
    )
    const loadModuleCalls: string[] = []
    const hostsSeen: unknown[] = []
    try {
      const r = createClientRouter({
        patterns: mPatterns,
        initial: mInitial("index", "/"),
        loadModule: async (id: string) => {
          loadModuleCalls.push(id)
        },
        fetchData: async (...args: unknown[]) => {
          hostsSeen.push(args[5])
          return { v: 1, data: { id: "1" } }
        },
      })
      await r.submit("/", "raw")
      expect(loadModuleCalls).toEqual(["index"])
      expect(hostsSeen).toEqual([undefined])
    } finally {
      spy.mockRestore()
    }
  })

  test("an intercept boundary with a string mode is not an intercept", async () => {
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/", {
        boundaries: { weird: { name: "weird", mode: "static", status: "unresolved" } },
      }),
      routeHooks: { index: { boundaries: [{ name: "weird", mode: "static" }] } },
      fetchData: async () => ({ id: "1" }),
    })
    await r.navigate("/users/1")
    expect(r.snapshot().path).toBe("/users/1")
    expect(r.snapshot().intercepted).toBeUndefined()
  })

  test("an overlong intercept pattern is not an intercept", async () => {
    const longPattern = `/photos/:${"x".repeat(3000)}`
    const r = createClientRouter({
      patterns: [...mPatterns, { routeId: "photo", pattern: "/photos/:id" }],
      initial: mInitial("index", "/", {
        boundaries: {
          photo: { name: "photo", mode: { intercept: longPattern }, status: "unresolved" },
        },
      }),
      routeHooks: { index: { boundaries: [{ name: "photo", mode: { intercept: longPattern } }] } },
      fetchData: async () => ({ id: "1" }),
    })
    await r.navigate("/photos/1")
    expect(r.snapshot().path).toBe("/photos/1")
    expect(r.snapshot().intercepted).toBeUndefined()
  })

  test("prefetch retains no layouts and an unmatched prefetch evicts nothing", async () => {
    const navigations: unknown[] = []
    let fetches = 0
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      fetchData: async (_p, m, _s, nav) => {
        fetches++
        navigations.push(nav)
        return { id: m.params.id ?? "" }
      },
    })
    await r.prefetch("/users/1")
    expect(navigations).toEqual([undefined])
    for (let i = 2; i <= 10; i++) await r.prefetch(`/users/${i}`)
    await r.prefetch("/nope/unknown")
    await r.navigate("/users/1")
    expect(fetches).toBe(10)
  })

  test("the default transport carries the navigation signal", async () => {
    let seenSignal: unknown
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      fetch: async (_u, init) => {
        seenSignal = init?.signal
        return new Response(JSON.stringify({ v: 1, data: { id: "9" } }), {
          headers: { "content-type": "application/json" },
        })
      },
    })
    await r.navigate("/users/9")
    expect(seenSignal).toBeInstanceOf(AbortSignal)
    expect(r.snapshot().data).toEqual({ id: "9" })
  })

  test("a client loader that never asks the server needs no fetch", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      routeHooks: { user: { clientLoader: async () => "client" } },
      fetchData: async () => {
        fetches++
        return { v: 1, data: "server" }
      },
    })
    await r.navigate("/users/1")
    expect(r.snapshot().data).toBe("client")
    expect(fetches).toBe(0)
  })

  test("a handed-over prerendered list is not fetched when fetchData is provided", async () => {
    const prev = Reflect.get(globalThis, "__NIFRA_PRERENDERED__")
    Reflect.set(globalThis, "__NIFRA_PRERENDERED__", "https://example.com/list.json")
    const urls: string[] = []
    const spy = stubGlobalFetch(async (u) => {
      urls.push(String(u))
      return new Response("[]", { headers: { "content-type": "application/json" } })
    })
    try {
      createClientRouter({
        patterns: mPatterns,
        initial: mInitial("index", "/"),
        fetchData: async () => ({}),
      })
      expect(urls).toEqual([])
    } finally {
      Reflect.set(globalThis, "__NIFRA_PRERENDERED__", prev)
      spy.mockRestore()
    }
  })

  test("an identity announcement drops prefetches; no BroadcastChannel is tolerated", async () => {
    let fetches = 0
    const r = createClientRouter({
      patterns: mPatterns,
      initial: mInitial("index", "/"),
      fetchData: async (_p, m) => {
        fetches++
        return { id: m.params.id ?? "" }
      },
    })
    await r.prefetch("/users/1")
    const channel = new BroadcastChannel(IDENTITY_CHANNEL)
    channel.postMessage("sign-out")
    await new Promise((resolve) => setTimeout(resolve, 50))
    channel.close()
    await r.navigate("/users/1")
    expect(fetches).toBe(2)

    const saved = Reflect.get(globalThis, "BroadcastChannel")
    Reflect.deleteProperty(globalThis, "BroadcastChannel")
    try {
      expect(() =>
        createClientRouter({
          patterns: mPatterns,
          initial: mInitial("index", "/"),
          fetchData: async () => ({}),
        }),
      ).not.toThrow()
    } finally {
      Reflect.set(globalThis, "BroadcastChannel", saved)
    }
  })

  test("reloading a status page loads its route module and passes no hole hosts", async () => {
    const spy = stubGlobalFetch(
      async () =>
        new Response(JSON.stringify({ saved: true }), {
          headers: { "content-type": "application/json" },
        }),
    )
    const loadModuleCalls: string[] = []
    const hostsSeen: unknown[] = []
    try {
      const r = createClientRouter({
        patterns: mPatterns,
        initial: mInitial("_404", "/users/1", {
          boundaries: {
            hole: { name: "hole", mode: "dynamic", status: "ready", ppr: true, data: {} },
          },
        }),
        loadModule: async (id: string, p?: string) => {
          loadModuleCalls.push(`${id}@${p}`)
        },
        fetchData: async (...args: unknown[]) => {
          hostsSeen.push(args[5])
          return { v: 1, data: { id: "1" } }
        },
      })
      await r.submit("/users/1", "raw", { revalidate: true })
      expect(loadModuleCalls).toContain("user@/users/1")
      expect(hostsSeen).toEqual([undefined])
      expect(r.snapshot().routeId).toBe("user")
    } finally {
      spy.mockRestore()
    }
  })
})
