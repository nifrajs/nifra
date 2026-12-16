import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import type { BoundaryState } from "../src/boundary.ts"
import { identityChanged, onIdentityChange } from "../src/identity.ts"
import { keepAliveTable, slotDepths } from "../src/internal/keep-alive-table.ts"
import {
  checkSlotCss,
  createSlotParking,
  KEEP_ALIVE_MAX_AGE_MS,
  KEPT_PAGES_GLOBAL,
  type KeepAliveClientOptions,
  type KeepAliveDropReason,
  type KeepAliveRouter,
  type KeptPageInfo,
  keepAliveClient,
  PAGE_HIDE_EVENT,
  PAGE_SHOW_EVENT,
  rememberView,
  type SlotNode,
  slotTree,
} from "../src/keep-alive.ts"
import { buildManifest, type ClientRouteHooks, type RouteModule } from "../src/manifest.ts"
import { createMutation } from "../src/query.ts"
import type { MatchChain } from "../src/render-seam.ts"
import {
  type ClientRouter,
  createClientRouter,
  type DataText,
  type Fetcher,
  type FetchRouteData,
  type RouteMatch,
  type RouterState,
} from "../src/router.ts"

// ---- a browser stand-in: history entries, the cookie jar and other tabs -------------------------

class FakeHistory {
  entries: Record<string, unknown>[] = [{ nifraIndex: 0 }]
  at = 0
  get state(): Record<string, unknown> | undefined {
    return this.entries[this.at]
  }
  replaceState(state: Record<string, unknown>): void {
    this.entries[this.at] = state
  }
  /** A link or form: `installHistory` pushes a fresh entry before it navigates. */
  push(): void {
    this.entries.splice(this.at + 1)
    this.at++
    this.entries.push({ nifraIndex: this.at })
  }
  /** A replace navigation rewrites the entry on screen without an instance. */
  replace(): void {
    this.entries[this.at] = { nifraIndex: this.at }
  }
  go(delta: number): void {
    this.at += delta
  }
}

class FakeChannel {
  static open: FakeChannel[] = []
  readonly sent: unknown[] = []
  readonly #listeners = new Set<(event: { data: unknown }) => void>()
  constructor(readonly name: string) {
    FakeChannel.open.push(this)
  }
  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.#listeners.add(listener)
  }
  postMessage(message: unknown): void {
    this.sent.push(message)
    for (const other of FakeChannel.open)
      if (other !== this && other.name === this.name) other.receive(message)
  }
  receive(data: unknown = "changed"): void {
    for (const listener of [...this.#listeners]) listener({ data })
  }
  close(): void {}
}

// Restored as they were: a `document` left defined, even as undefined, turns off code generation
// in the output guard for every later test in the process.
const saved = ["history", "document", "BroadcastChannel"].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
)
// The value at `path` inside `value`, or undefined where a step is not an object.
const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (step, key) => (typeof step === "object" && step !== null ? Reflect.get(step, key) : undefined),
    value,
  )
let fakeHistory: FakeHistory
let fakeDocument: {
  cookie: string
  visibilityState: string
  activeElement: unknown
  styleSheets: unknown[]
}
beforeEach(() => {
  fakeHistory = new FakeHistory()
  fakeDocument = { cookie: "", visibilityState: "visible", activeElement: null, styleSheets: [] }
  Reflect.set(globalThis, "history", fakeHistory)
  Reflect.set(globalThis, "document", fakeDocument)
  Reflect.set(globalThis, "BroadcastChannel", FakeChannel)
  FakeChannel.open = []
})
afterEach(() => {
  for (const [name, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(globalThis, name)
    else Object.defineProperty(globalThis, name, descriptor)
})

// ---- the router under the layer -----------------------------------------------------------------

const state = (routeId: string, path: string, extra: Partial<RouterState> = {}): RouterState => ({
  routeId,
  path,
  params: {},
  data: { path },
  pending: false,
  ...extra,
})

const fetcherStub = (): Fetcher & { submitted: number } => {
  const fetcher = {
    submitted: 0,
    snapshot: () => ({ pending: false, data: undefined }),
    subscribe: () => () => {},
    load: async () => {},
    submit: async () => {
      fetcher.submitted++
    },
  }
  return fetcher
}

interface FakeRouter {
  readonly inner: ClientRouter
  publish(next: RouterState): void
  readonly navigations: string[]
  readonly submits: string[]
  readonly invalidations: (readonly string[] | undefined)[]
  /** Hold `navigate` until the returned function runs. */
  hold(): () => void
  readonly fetcher: ReturnType<typeof fetcherStub>
}

const fakeRouter = (initial: RouterState): FakeRouter => {
  let current = initial
  const listeners = new Set<() => void>()
  const navigations: string[] = []
  const submits: string[] = []
  const invalidations: (readonly string[] | undefined)[] = []
  let held: Promise<void> | undefined
  const fetcher = fetcherStub()
  const inner: ClientRouter = {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    navigate: async (path) => {
      navigations.push(path)
      await held
    },
    submit: async (action) => {
      submits.push(action)
    },
    hydrate: async () => {},
    invalidate: async (paths) => {
      invalidations.push(paths)
    },
    prefetch: async () => {},
    fetcher: () => fetcher,
    fetchers: () => [fetcher],
    subscribeFetchers: () => () => {},
    match: (path) => ({ routeId: path, params: {} }),
    loadModule: async () => {},
    routeSlotsFor: () => ({}),
    routePattern: () => undefined,
  }
  return {
    inner,
    publish: (next) => {
      current = next
      for (const listener of [...listeners]) listener()
    },
    navigations,
    submits,
    invalidations,
    hold: () => {
      let release = (): void => {}
      held = new Promise((resolve) => {
        release = () => {
          held = undefined
          resolve()
        }
      })
      return release
    },
    fetcher,
  }
}

const chain = (...ids: string[]): MatchChain => ({ ids, handles: ids.map(() => undefined) })
const CHAINS: Record<string, MatchChain> = {
  list: chain("_layout", "list"),
  detail: chain("_layout", "detail"),
  item: chain("_layout", "shop/_layout", "item"),
}

interface Setup {
  readonly router: KeepAliveRouter
  readonly fake: FakeRouter
  readonly client: ReturnType<typeof keepAliveClient>
  readonly drops: [KeepAliveDropReason, readonly string[]][]
  /** A link to `next`: a fresh entry, the router's pending tick, then the settled page. */
  push(next: RouterState): void
  /** Back or forward by `delta` to a page whose reload settles with `next`. */
  traverse(delta: number, next: RouterState): Promise<void>
}

const setup = (
  initial: RouterState,
  options: {
    readonly hooks?: Record<string, ClientRouteHooks>
    readonly max?: number
    readonly fetchData?: KeepAliveClientOptions["fetchData"]
    readonly layouts?: readonly string[]
    readonly chains?: Record<string, MatchChain>
  } = {},
): Setup => {
  const fake = fakeRouter(initial)
  const drops: [KeepAliveDropReason, readonly string[]][] = []
  const hooks = options.hooks ?? { list: { keepAlive: true }, item: { keepAlive: true } }
  const clientOptions: {
    -readonly [K in keyof KeepAliveClientOptions]: KeepAliveClientOptions[K]
  } = {
    table: { routes: Object.keys(hooks), layouts: options.layouts ?? ["shop/_layout"] },
    routeHooks: hooks,
    matchChains: options.chains ?? CHAINS,
    onDrop: (reason, instances) => drops.push([reason, instances]),
  }
  if (options.max !== undefined) clientOptions.max = options.max
  if (options.fetchData !== undefined) clientOptions.fetchData = options.fetchData
  const client = keepAliveClient(clientOptions)
  const router = client.attach(fake.inner)
  return {
    router,
    fake,
    client,
    drops,
    push: (next) => {
      fakeHistory.push()
      fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: next.path })
      fake.publish(next)
    },
    traverse: async (delta, next) => {
      fakeHistory.go(delta)
      const done = router.navigate(next.path)
      fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: next.path })
      fake.publish(next)
      await done
    },
  }
}

const keptOf = (router: KeepAliveRouter): string[] =>
  (router.snapshot().kept ?? []).map((page) => page.state.path)

// ---- the router layer ----------------------------------------------------------------------------

describe("keepAliveClient", () => {
  test("stamping a legacy primitive history state does not copy its characters", () => {
    Reflect.set(fakeHistory.entries, 0, "legacy")
    const { router } = setup(state("list", "/list/1"))
    expect(fakeHistory.state).toEqual({ nifraInstance: router.snapshot().instance })
  })

  test("a pending same-entry update prevents the next page from being kept", () => {
    const { router, fake, push } = setup(state("list", "/list/1"), {
      hooks: { list: { keepAlive: true }, detail: { keepAlive: true } },
    })
    push(state("detail", "/detail"))
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/detail" })
    router.dropKept()
    push(state("list", "/list/2"))
    expect(keptOf(router)).not.toContain("/detail")
  })

  test("a replace at the current history index does not drop forward kept pages", async () => {
    const { router, fake, push } = setup(state("list", "/list/1"))
    push(state("list", "/list/2"))
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/list/1" })
    fake.publish(state("list", "/list/1"))
    await restoring
    expect(keptOf(router)).toEqual(["/list/2"])

    fakeHistory.replace()
    fake.publish(state("item", "/item"))
    expect(keptOf(router)).toEqual(["/list/2"])
  })

  test("rememberView is safe when no document exists", () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "document")
    try {
      Reflect.deleteProperty(globalThis, "document")
      expect(() => rememberView([])).not.toThrow()
    } finally {
      if (before === undefined) Reflect.deleteProperty(globalThis, "document")
      else Object.defineProperty(globalThis, "document", before)
    }
  })

  test("a completed restore stops supplying kept data to later loads", async () => {
    let baseCalls = 0
    const { router, push, fake, client } = setup(state("list", "/list/1"), {
      fetchData: async (path) => {
        baseCalls++
        return { from: path }
      },
    })
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")
    release()
    await restoring

    const loaded = await client.fetchData("/list/1", { routeId: "list", params: {} })
    expect(loaded).toEqual({ from: "/list/1" })
    expect(baseCalls).toBe(1)
  })

  test("a restore that lands on another page creates a new active instance", async () => {
    const modal = state("list", "/photo/3", {
      intercepted: { boundary: "photo", pagePath: "/list/1" },
    })
    const { router, push, fake } = setup(state("list", "/list/1"))
    const first = router.snapshot().instance
    push(modal)
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/photo/3")
    fake.publish(state("detail", "/detail/2"))
    expect(router.snapshot().instance).not.toBe(first)
    release()
    await restoring
  })

  test("a page left by a push is kept, and back to its own entry shows that same instance", async () => {
    const list = state("list", "/list/1", { params: { id: "1" } })
    const { router, push, fake, traverse } = setup(list)
    const first = router.snapshot().instance
    expect(first).toBeString()
    expect(fakeHistory.entries[0]?.nifraInstance).toBe(first)

    push(state("detail", "/detail"))
    expect(router.snapshot().kept).toEqual([{ instance: String(first), state: list }])
    expect(router.snapshot().instance).not.toBe(first)

    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")
    // On screen at once, before the router reloads it.
    expect(router.snapshot()).toMatchObject({
      instance: first,
      data: list.data,
      restored: true,
      revalidating: true,
    })
    expect(router.snapshot().kept).toBeUndefined()
    expect(fake.navigations).toEqual(["/list/1"])
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/list/1" })
    expect(router.snapshot().restored).toBe(true)
    // The reload lands: the router's state, with the kept params' identity.
    const reloaded = state("list", "/list/1", { params: { id: "1" }, data: { fresh: true } })
    fake.publish(reloaded)
    await restoring
    expect(router.snapshot()).toMatchObject({ instance: first, data: { fresh: true } })
    expect(router.snapshot().restored).toBeUndefined()
    expect(router.snapshot().params).toBe(list.params)
    void traverse
  })

  test("a page left by a replace is discarded with its entry", () => {
    const { router, fake } = setup(state("list", "/list/1"))
    fakeHistory.replace()
    fake.publish(state("detail", "/detail"))
    expect(router.snapshot().kept).toBeUndefined()
  })

  test("only a settled page whose route exports keepAlive is kept", () => {
    const { router, push, fake } = setup(state("detail", "/detail"))
    push(state("detail", "/detail/2"))
    expect(router.snapshot().kept).toBeUndefined()
    push(state("list", "/list/1"))
    fakeHistory.push()
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/detail" })
    expect(router.snapshot().kept).toBeUndefined()
  })

  test("a page left with a boundary open is kept with it, and back to that entry opens it again", async () => {
    const photo: BoundaryState = {
      name: "photo",
      mode: { intercept: "/photo/[id]" },
      status: "ready",
      data: { photo: 3 },
    }
    const modal = state("list", "/photo/3", {
      intercepted: { boundary: "photo", pagePath: "/list/1" },
      boundaries: { photo },
    })
    const { router, push, fake } = setup(state("list", "/list/1"))
    const first = router.snapshot().instance
    // Opening the boundary does not leave the page; leaving it then keeps both.
    push(modal)
    expect(router.snapshot().instance).toBe(first)
    expect(fakeHistory.entries[1]?.nifraInstance).toBe(first)
    push(state("detail", "/detail"))
    expect(router.snapshot().kept).toEqual([{ instance: String(first), state: modal }])

    const step = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/photo/3")
    expect(router.snapshot()).toMatchObject({ instance: first, path: "/photo/3", restored: true })
    expect(router.snapshot().intercepted).toEqual(modal.intercepted)
    // The router loads the page under the boundary first; on its own it is not what was left.
    expect(fake.navigations).toEqual(["/list/1"])
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/list/1" })
    fake.publish(state("list", "/list/1", { data: { fresh: "page" } }))
    expect(router.snapshot()).toMatchObject({ path: "/photo/3", restored: true })
    step()
    // Then the target, which the router opens in the boundary over that page.
    await Promise.resolve()
    await Promise.resolve()
    expect(fake.navigations).toEqual(["/list/1", "/photo/3"])
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/photo/3" })
    expect(router.snapshot().restored).toBe(true)
    const reopened = { ...modal, data: { fresh: "page" } }
    fake.publish(reopened)
    await restoring
    expect(router.snapshot()).toMatchObject({ instance: first, data: { fresh: "page" } })
    expect(router.snapshot().intercepted).toEqual(modal.intercepted)
    expect(router.snapshot().restored).toBeUndefined()
  })

  test("a kept boundary's target reloads shared onto what it showed, or shows that unrequested", async () => {
    const photo: BoundaryState = {
      name: "photo",
      mode: { intercept: "/photo/[id]" },
      status: "ready",
      data: { tags: [1] },
    }
    const modal = state("list", "/photo/3", {
      data: { rows: [1] },
      intercepted: { boundary: "photo", pagePath: "/list/1" },
      boundaries: { photo },
    })
    const requests: string[] = []
    let respond = (path: string, _read?: DataText): unknown => ({ v: 1, data: { path } })
    const once = async (revalidate: boolean, check: (client: Setup["client"]) => Promise<void>) => {
      const { router, push, fake, client } = setup(state("list", "/list/1"), {
        hooks: { list: { keepAlive: { revalidate } } },
        fetchData: async (path, _match, _signal, _navigation, _purpose, _hosts, read) => {
          requests.push(path)
          return respond(path, read)
        },
      })
      push(modal)
      push(state("detail", "/detail"))
      const release = fake.hold()
      fakeHistory.go(-1)
      const restoring = router.navigate("/photo/3")
      await check(client)
      release()
      await restoring
    }
    const match: RouteMatch = { routeId: "photo", params: {} }

    await once(false, async (client) => {
      expect(await client.fetchData("/list/1", match)).toMatchObject({ v: 1, data: modal.data })
      expect(await client.fetchData("/photo/3", match)).toEqual({
        v: 1,
        data: photo.data,
        live: undefined,
      })
      expect(requests).toEqual([])
    })
    await once(true, async (client) => {
      respond = () => ({ v: 1, data: { tags: [1] } })
      expect(at(await client.fetchData("/photo/3", match), "data")).toBe(photo.data)
      respond = () => ({ tags: [1] })
      expect(await client.fetchData("/photo/3", match)).toBe(photo.data)
      respond = () => ({ v: 1, data: null, status: 404 })
      expect(await client.fetchData("/photo/3", match)).toEqual({ v: 1, data: null, status: 404 })
      respond = (_path, read) => read
      const read: DataText = { previous: '{"tags":[1]}' }
      expect(
        await client.fetchData("/photo/3", match, undefined, undefined, undefined, undefined, read),
      ).toBe(read)
      respond = () => {
        throw new Error("offline")
      }
      expect(await client.fetchData("/photo/3", match)).toEqual({
        v: 1,
        data: photo.data,
        live: undefined,
      })
    })
    expect(requests).toEqual(["/photo/3", "/photo/3", "/photo/3", "/photo/3", "/photo/3"])
  })

  test("a modal restore that the router does not answer on the page ends there", async () => {
    const modal = state("list", "/photo/3", {
      intercepted: { boundary: "photo", pagePath: "/list/1" },
    })
    const { router, push, fake } = setup(state("list", "/list/1"))
    push(modal)
    push(state("detail", "/detail"))
    fakeHistory.go(-1)
    // The page's reload settles without a publish: the router is still on the page being left.
    await router.navigate("/photo/3")
    expect(fake.navigations).toEqual(["/list/1"])
    push(state("detail", "/detail/2"))
    expect(router.snapshot().restored).toBeUndefined()
  })

  test("a link to a kept page's path renders a fresh page", async () => {
    const { router, push, fake } = setup(state("list", "/list/1"))
    const first = router.snapshot().instance
    push(state("detail", "/detail"))
    fakeHistory.push()
    await router.navigate("/list/1")
    expect(fake.navigations).toEqual(["/list/1"])
    fake.publish(state("list", "/list/1"))
    expect(router.snapshot().instance).not.toBe(first)
    expect(keptOf(router)).toEqual(["/list/1"])
  })

  test("a new pathname of a keepAlive route is a new instance; a new query string is not", () => {
    const { router, fake, push } = setup(state("list", "/list/1"))
    const first = router.snapshot().instance
    fakeHistory.replace()
    fake.publish(state("list", "/list/1?sort=name"))
    expect(router.snapshot().instance).toBe(first)
    push(state("list", "/list/2"))
    expect(router.snapshot().instance).not.toBe(first)
    expect(keptOf(router)).toEqual(["/list/1?sort=name"])
  })

  test("a push after going back cuts the pages ahead of it", async () => {
    const { router, push, traverse, drops } = setup(state("list", "/list/1"))
    push(state("list", "/list/2"))
    push(state("list", "/list/3"))
    await traverse(-1, state("list", "/list/2"))
    await traverse(-1, state("list", "/list/1"))
    expect(keptOf(router)).toEqual(["/list/3", "/list/2"])
    push(state("detail", "/detail"))
    expect(drops.map(([reason, gone]) => [reason, gone.length])).toEqual([["forward", 2]])
    expect(keptOf(router)).toEqual(["/list/1"])
  })

  test("past the cap the page shown longest ago goes first", () => {
    const { router, push, drops } = setup(state("list", "/list/1"), { max: 2 })
    push(state("list", "/list/2"))
    push(state("list", "/list/3"))
    push(state("detail", "/detail"))
    expect(keptOf(router)).toEqual(["/list/2", "/list/3"])
    expect(drops.map(([reason]) => reason)).toEqual(["lru"])
  })

  test("a page hidden longer than its maxAge is dropped, and back renders it fresh", async () => {
    let at = 1_000
    const clock = spyOn(Date, "now").mockImplementation(() => at)
    try {
      const { router, push, fake, drops } = setup(state("list", "/list/1"), {
        hooks: { list: { keepAlive: { maxAge: 500 } } },
      })
      push(state("detail", "/detail"))
      at += 501
      fakeHistory.go(-1)
      await router.navigate("/list/1")
      expect(drops).toEqual([["expired", [expect.any(String)]]])
      expect(router.snapshot().restored).toBeUndefined()
      expect(fake.navigations).toEqual(["/list/1"])
    } finally {
      clock.mockRestore()
    }
  })

  test("the default hidden-page maxAge is ten minutes", () => {
    expect(KEEP_ALIVE_MAX_AGE_MS).toBe(600_000)
  })

  test("revalidate: false shows the kept data without a request, until a submit marks it stale", async () => {
    const requests: string[] = []
    const kept = state("list", "/list/1", { layoutData: [{ nav: 1 }] })
    const { router, push, fake, client } = setup(kept, {
      hooks: { list: { keepAlive: { revalidate: false } } },
      fetchData: async (path) => {
        requests.push(path)
        return { v: 1, data: { path } }
      },
    })
    const match: RouteMatch = { routeId: "list", params: {} }
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")
    expect(router.snapshot().revalidating).toBe(false)
    expect(await client.fetchData("/list/1", match)).toEqual({
      v: 1,
      data: kept.data,
      layoutData: kept.layoutData,
      serverComponents: undefined,
      live: undefined,
    })
    expect(requests).toEqual([])
    release()
    await restoring

    // A submit while the page is hidden marks it stale: it reloads when shown.
    push(state("detail", "/detail"))
    await router.submit("/detail", "x=1")
    expect(fake.submits).toEqual(["/detail"])
    fakeHistory.go(-1)
    void router.navigate("/list/1")
    expect(router.snapshot().revalidating).toBe(true)
    await client.fetchData("/list/1", match)
    expect(requests).toEqual(["/list/1"])
  })

  test("a restored page's hole hosts reload as fills, taken even when the route keeps its data", async () => {
    const empty: BoundaryState = { name: "cart", mode: "dynamic", status: "pending", ppr: true }
    const host = (fill?: unknown): BoundaryState =>
      fill === undefined ? empty : { ...empty, fill }
    const side: BoundaryState = { name: "side", mode: "static", status: "ready", data: { a: 1 } }
    const kept = state("list", "/list/1", { boundaries: { cart: host(), side } })
    const sent: (readonly string[] | undefined)[] = []
    let respond = (): unknown => ({
      v: 1,
      data: { fresh: true },
      boundaries: { cart: host({ v: 1, html: "<p>2</p>" }), side: { ...side, data: { a: 2 } } },
    })
    const once = async (revalidate: boolean, check: (client: Setup["client"]) => Promise<void>) => {
      const { router, push, fake, client } = setup(kept, {
        hooks: { list: { keepAlive: { revalidate } } },
        fetchData: async (_path, _match, _signal, _navigation, _purpose, hosts) => {
          sent.push(hosts)
          return respond()
        },
      })
      push(state("detail", "/detail"))
      const release = fake.hold()
      fakeHistory.go(-1)
      const restoring = router.navigate("/list/1")
      await check(client)
      release()
      await restoring
    }
    const match: RouteMatch = { routeId: "list", params: {} }

    await once(true, async (client) => {
      const payload = await client.fetchData("/list/1", match)
      expect(at(payload, "data")).toEqual({ fresh: true })
      expect(at(payload, "boundaries", "cart", "fill")).toEqual({ v: 1, html: "<p>2</p>" })
    })
    await once(false, async (client) => {
      expect(at(await client.fetchData("/list/1", match), "boundaries")).toEqual({
        cart: host({ v: 1, html: "<p>2</p>" }),
        side,
      })
      respond = () => ({ v: 1, data: null, status: 404 })
      expect(at(await client.fetchData("/list/1", match), "boundaries")).toEqual(kept.boundaries)
      respond = () => {
        throw new Error("offline")
      }
      expect(at(await client.fetchData("/list/1", match), "data")).toBe(kept.data)
    })
    expect(sent).toEqual([["cart"], ["cart"], ["cart"], ["cart"]])
  })

  test("a restore's reload is shared onto the kept data, and falls back to it on failure", async () => {
    const kept = state("list", "/list/1", {
      data: { rows: [{ id: 1 }], title: "a" },
      layoutData: [{ nav: [1] }, { side: [2] }],
      boundaries: { modal: { name: "modal", mode: "static", status: "ready", data: { x: 1 } } },
    })
    let respond: () => unknown = () => ({})
    let seen: readonly unknown[] = []
    const { router, push, fake, client } = setup(kept, {
      fetchData: async (...args) => {
        seen = args
        return respond()
      },
    })
    const match: RouteMatch = { routeId: "list", params: {} }
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")

    respond = () => ({
      v: 1,
      data: { rows: [{ id: 1 }], title: "b" },
      layoutData: [{ nav: [1] }, { side: [3] }],
      retained: [1],
      boundaries: { modal: { name: "modal", mode: "static", status: "ready", data: { x: 1 } } },
    })
    const shared = await client.fetchData("/list/1", match)
    expect(at(shared, "data", "rows")).toBe(at(kept.data, "rows"))
    expect(at(shared, "data", "title")).toBe("b")
    expect(at(shared, "layoutData", "0")).toBe(kept.layoutData?.[0])
    // A retained layout keeps the value the server skipped sending, untouched.
    expect(at(shared, "layoutData", "1")).toEqual({ side: [3] })
    expect(at(shared, "boundaries")).toBe(kept.boundaries)

    respond = () => ({ v: 1, data: null, status: 404 })
    expect(await client.fetchData("/list/1", match)).toEqual({ v: 1, data: null, status: 404 })
    respond = () => ({ rows: [{ id: 1 }], title: "a" })
    expect(await client.fetchData("/list/1", match)).toBe(kept.data)

    respond = () => {
      throw new Error("offline")
    }
    expect(await client.fetchData("/list/1", match)).toMatchObject({ v: 1, data: kept.data })
    const redirect = Object.assign(new Error("moved"), { redirectTo: "/login" })
    respond = () => {
      throw redirect
    }
    await expect(client.fetchData("/list/1", match)).rejects.toBe(redirect)
    const aborted = new AbortController()
    aborted.abort()
    respond = () => {
      throw new Error("aborted")
    }
    await expect(client.fetchData("/list/1", match, aborted.signal)).rejects.toThrow("aborted")
    // Another path goes straight to the transport.
    respond = () => "other"
    expect(await client.fetchData("/detail", match)).toBe("other")
    // The transport gets every argument, and its answer for a response text the path already shows
    // (the `read` object itself) comes back unshared.
    const read: DataText = { previous: "{}" }
    respond = () => read
    expect(
      await client.fetchData("/list/1", match, undefined, undefined, "prefetch", ["h"], read),
    ).toBe(read)
    expect(seen.slice(4)).toEqual(["prefetch", ["h"], read])
    release()
    await restoring
  })

  test("a route that opts out of sharing gets the response as sent", async () => {
    const kept = state("list", "/list/1", { data: { rows: [1] } })
    const { router, push, fake, client } = setup(kept, {
      hooks: { list: { keepAlive: true, shareData: false } },
      fetchData: async () => ({ v: 1, data: { rows: [1] } }),
    })
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")
    const payload = await client.fetchData("/list/1", { routeId: "list", params: {} })
    expect(at(payload, "data")).not.toBe(kept.data)
    release()
    await restoring
  })

  test("a restore to a path whose query changed reloads even with revalidate: false", async () => {
    const { router, push, fake } = setup(state("list", "/list/1"), {
      hooks: { list: { keepAlive: { revalidate: false } } },
    })
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1?page=2")
    expect(router.snapshot().revalidating).toBe(true)
    release()
    await restoring
  })

  test("a restore that the router answers with a redirect hands the page to the router", async () => {
    const { router, push, fake } = setup(state("list", "/list/1"))
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/1")
    fake.publish({ ...fake.inner.snapshot(), pending: true, pendingPath: "/login" })
    expect(router.snapshot().restored).toBeUndefined()
    fake.publish(state("detail", "/login"))
    expect(router.snapshot().path).toBe("/login")
    release()
    await restoring
  })

  test("a restore that settles without a publish ends with its navigation", async () => {
    const { router, push } = setup(state("list", "/list/1"))
    push(state("detail", "/detail"))
    fakeHistory.go(-1)
    await router.navigate("/list/1")
    // The next navigation is the router's again.
    push(state("detail", "/detail"))
    expect(router.snapshot().restored).toBeUndefined()
  })

  test("a submit or an invalidation waits for a restore in flight, and marks kept pages stale", async () => {
    const { router, push, fake } = setup(state("list", "/list/1"))
    push(state("list", "/list/2"))
    push(state("detail", "/detail"))
    const release = fake.hold()
    fakeHistory.go(-1)
    const restoring = router.navigate("/list/2")
    let submitted = false
    const submit = router.submit("/list/2", "x=1").then(() => {
      submitted = true
    })
    const invalidated = router.invalidate(["/list/1"])
    await Promise.resolve()
    expect(submitted).toBe(false)
    expect(fake.submits).toEqual([])
    fake.publish(state("list", "/list/2"))
    release()
    await Promise.all([restoring, submit, invalidated])
    expect(fake.submits).toEqual(["/list/2"])
    expect(fake.invalidations).toEqual([["/list/1"]])
    // With nothing restoring, an invalidation reaches the router in the caller's own turn.
    void router.invalidate(["/list/2"])
    expect(fake.invalidations).toEqual([["/list/1"], ["/list/2"]])
  })

  test("a fetcher's submit marks kept pages stale; the rest passes through", async () => {
    const { router, fake } = setup(state("list", "/list/1"))
    const fetcher = router.fetcher("f")
    expect(router.fetcher("f")).toBe(fetcher)
    await fetcher.submit("/x", "a=1")
    expect(fake.fetcher.submitted).toBe(1)
    expect(fetcher.snapshot).toBe(fake.fetcher.snapshot)
    expect(router.fetchers()).toEqual([fake.fetcher])
    expect(router.match("/a")).toEqual({ routeId: "/a", params: {} })
    expect(router.subscribeFetchers(() => {})).toBeFunction()
    await router.hydrate()
    await router.prefetch("/a")
  })

  test("while a loading view shows, the page being left stays mounted with no instance on screen", () => {
    const { router, fake } = setup(state("list", "/list/1"))
    const first = router.snapshot().instance
    fakeHistory.push()
    fake.publish(state("detail", "/detail", { pending: true, pendingPath: "/detail" }))
    expect(router.snapshot().instance).toBeUndefined()
    expect(router.snapshot().kept?.map((page) => page.instance)).toEqual([String(first)])
    fake.publish(state("detail", "/detail"))
    expect(router.snapshot().kept?.map((page) => page.instance)).toEqual([String(first)])
    expect(router.snapshot().instance).toBeString()
  })

  test("dropKept mid-navigation leaves the page being left unkept", () => {
    const { router, fake, drops } = setup(state("list", "/list/1"))
    fakeHistory.push()
    fake.publish(state("detail", "/detail", { pending: true, pendingPath: "/detail" }))
    router.dropKept()
    fake.publish(state("detail", "/detail"))
    expect(router.snapshot().kept).toBeUndefined()
    expect(drops).toEqual([])
    // With nothing kept and no navigation running, it is a no-op.
    router.dropKept("manual")
  })

  test("a kept page that would leave the page on screen inside an unwrapped layout is dropped", () => {
    const { router, push, drops } = setup(state("item", "/shop/a"), { layouts: [] })
    push(state("detail", "/detail"))
    expect(router.snapshot().kept).toBeUndefined()
    expect(drops.map(([reason]) => reason)).toEqual(["layout"])
  })

  test("a page being left that cannot be placed is not kept when its navigation settles", () => {
    const { router, fake } = setup(state("item", "/shop/a"), { layouts: [] })
    fakeHistory.push()
    fake.publish(state("detail", "/detail", { pending: true, pendingPath: "/detail" }))
    fake.publish(state("detail", "/detail"))
    expect(router.snapshot().kept).toBeUndefined()
  })

  test("beforePublish sees each state first; dropKept publishes the drop", () => {
    const { router, push, drops } = setup(state("list", "/list/1"))
    const seen: (string | undefined)[] = []
    const stop = router.beforePublish((next) => seen.push(next.path))
    let published = 0
    const unsubscribe = router.subscribe(() => published++)
    push(state("detail", "/detail"))
    router.dropKept()
    expect(drops.map(([reason]) => reason)).toEqual(["manual"])
    expect(router.snapshot().kept).toBeUndefined()
    stop()
    unsubscribe()
    push(state("list", "/list/2"))
    // The router's pending tick, the settled page, then the drop.
    expect(seen).toEqual(["/list/1", "/detail", "/detail"])
    expect(published).toBe(3)
  })

  // The document's shared identity channel needs a `window`; it is rebuilt for the test and put back.
  const withSharedChannel = async (run: () => void | Promise<void>): Promise<void> => {
    const slot = Symbol.for("nifra.identity.channel")
    const channelBefore = Object.getOwnPropertyDescriptor(globalThis, slot)
    const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window")
    Reflect.deleteProperty(globalThis, slot)
    Object.defineProperty(globalThis, "window", { value: {}, configurable: true, writable: true })
    try {
      await run()
    } finally {
      for (const [name, before] of [
        [slot, channelBefore],
        ["window", windowBefore],
      ] as const) {
        if (before === undefined) Reflect.deleteProperty(globalThis, name)
        else Object.defineProperty(globalThis, name, before)
      }
    }
  }

  test("a new epoch cookie after a navigation drops every kept page and tells the other tabs, not this tab's own listeners", async () => {
    await withSharedChannel(() => {
      fakeDocument.cookie = "theme=dark; nifra-epoch=a"
      const { router, push, drops } = setup(state("list", "/list/1"))
      let heard = 0
      onIdentityChange(() => {
        heard++
      })
      push(state("list", "/list/2"))
      fakeDocument.cookie = "theme=dark; nifra-epoch=b"
      push(state("detail", "/detail"))
      expect(router.snapshot().kept).toBeUndefined()
      expect(drops.map(([reason]) => reason)).toEqual(["identity"])
      expect(FakeChannel.open.flatMap((channel) => channel.sent)).toEqual(["changed"])
      // The tab that noticed the epoch acted on it already: its listeners hear no echo of its own post.
      expect(heard).toBe(0)
    })
  })

  test("a mutation in flight when a new epoch cookie is read keeps running, and is discarded when it lands", async () => {
    await withSharedChannel(async () => {
      fakeDocument.cookie = "nifra-epoch=alice"
      const { push } = setup(state("list", "/list/1"))
      let finish!: (value: number) => void
      let signal: AbortSignal | undefined
      const callbacks: string[] = []
      const mutation = createMutation(
        (_variables: undefined, context) => {
          signal = context.signal
          return new Promise<number>((done) => {
            finish = done
          })
        },
        {
          onSuccess: () => {
            callbacks.push("success")
          },
          onSettled: () => {
            callbacks.push("settled")
          },
        },
      )
      const pending = mutation.mutate(undefined)
      push(state("list", "/list/2"))
      fakeDocument.cookie = "nifra-epoch=bob"
      push(state("detail", "/detail"))
      // Reading the cookie drops kept pages and tells the other tabs; this tab's request is not aborted.
      expect(signal?.aborted).toBe(false)
      expect(mutation.snapshot().status).toBe("pending")
      finish(1)
      await expect(pending).rejects.toMatchObject({ name: "MutationCancelledError" })
      expect(signal?.aborted).toBe(true)
      expect(mutation.snapshot().status).toBe("idle")
      expect(callbacks).toEqual([])
    })
  })

  test("a restore whose page was kept under another epoch renders fresh", async () => {
    fakeDocument.cookie = "__Host-nifra-epoch=a"
    const { router, push, fake, drops } = setup(state("list", "/list/1"))
    push(state("detail", "/detail"))
    fakeDocument.cookie = "__Host-nifra-epoch=b; nifra-epoch=a"
    fakeHistory.go(-1)
    await router.navigate("/list/1")
    expect(drops.map(([reason]) => reason)).toEqual(["identity"])
    expect(router.snapshot().restored).toBeUndefined()
    expect(fake.navigations).toEqual(["/list/1"])
  })

  test("the page on screen through a sign-in is not kept with the previous visitor's data", async () => {
    fakeDocument.cookie = "nifra-epoch=alice"
    const { router, push, fake } = setup(state("list", "/list/1", { data: { owner: "alice" } }), {
      hooks: { list: { keepAlive: { revalidate: false } } },
    })
    fakeDocument.cookie = "nifra-epoch=bob"
    identityChanged()
    push(state("detail", "/detail"))
    expect(router.snapshot().kept).toBeUndefined()
    fakeHistory.go(-1)
    await router.navigate("/list/1")
    expect(router.snapshot().restored).toBeUndefined()
    expect(fake.navigations).toEqual(["/list/1"])
  })

  test("the page on screen is kept again once its data loads under the new epoch", () => {
    fakeDocument.cookie = "nifra-epoch=alice"
    const { router, push, fake } = setup(state("list", "/list/1", { data: { owner: "alice" } }))
    fakeDocument.cookie = "nifra-epoch=bob"
    identityChanged()
    // An update that loads nothing keeps the data, and the epoch, it had.
    fake.publish({ ...fake.inner.snapshot(), actionData: { ok: true } })
    push(state("detail", "/detail"))
    expect(keptOf(router)).toEqual([])
    push(state("list", "/list/2", { data: { owner: "bob" } }))
    fake.publish(state("list", "/list/2", { data: { owner: "bob", fresh: true } }))
    push(state("detail", "/detail"))
    expect(keptOf(router)).toEqual(["/list/2"])
  })

  for (const source of ["local", "broadcast"] as const) {
    const changeIdentity = (): void => {
      if (source === "local") identityChanged()
      else new FakeChannel("nifra-identity-v1").postMessage("changed")
    }

    test(`${source} bearer identity change prevents Back restoring the active visitor's data`, async () => {
      const alice = state("list", "/list/1", { data: { owner: "alice" } })
      const { router, push, fake } = setup(alice, {
        hooks: { list: { keepAlive: { revalidate: false } } },
      })
      changeIdentity()
      // Action-only publishes must not bless the old data under the new identity.
      fake.publish({ ...alice, actionData: { ok: true } })
      push(state("detail", "/detail"))
      expect(keptOf(router)).toEqual([])
      fakeHistory.go(-1)
      await router.navigate("/list/1")
      expect(router.snapshot().restored).toBeUndefined()
      expect(fake.navigations).toEqual(["/list/1"])
      expect(fakeDocument.cookie).toBe("")
    })

    for (const navigation of [false, true]) {
      test(`${source} identity change during a pending ${navigation ? "navigation" : "refresh"} does not bless its late data`, () => {
        const alice = state("list", "/list/1", { data: { owner: "alice" } })
        const { router, push, fake } = setup(alice, {
          hooks: { list: { keepAlive: { revalidate: false } }, detail: { keepAlive: true } },
        })
        const late = navigation
          ? state("detail", "/detail", { data: { owner: "alice-late" } })
          : state("list", "/list/1", { data: { owner: "alice-late" } })
        if (navigation) fakeHistory.push()
        fake.publish({ ...alice, pending: true, pendingPath: late.path })
        changeIdentity()
        fake.publish(late)
        push(state("item", "/item"))
        expect(keptOf(router)).toEqual([])
      })
    }

    for (const rejected of [false, true]) {
      test(`${source} unrelated invalidation ${rejected ? "rejection" : "completion"} releases its identity capture`, async () => {
        const alice = state("list", "/list/1", { data: { owner: "alice" } })
        const { router, push, fake } = setup(alice)
        if (rejected) spyOn(fake.inner, "invalidate").mockRejectedValueOnce(new Error("unrelated"))
        const invalidation = router.invalidate(["/unrelated"])
        if (rejected) await expect(invalidation).rejects.toThrow("unrelated")
        else await invalidation
        changeIdentity()
        // A submit/hydration reload starts through the inner router, without navigate's capture.
        fake.publish({ ...alice, pending: true })
        fake.publish(state("list", "/list/1", { data: { owner: "bob" } }))
        push(state("detail", "/detail"))
        expect(keptOf(router)).toEqual(["/list/1"])
      })
    }

    test(`${source} an older invalidation cannot clear a newer load's identity capture`, async () => {
      const alice = state("list", "/list/1", { data: { owner: "alice" } })
      const { router, push, fake } = setup(alice, { hooks: { detail: { keepAlive: true } } })
      const invalidation = router.invalidate(["/unrelated"])
      changeIdentity()
      fakeHistory.push()
      const release = fake.hold()
      const navigation = router.navigate("/detail")
      await invalidation
      changeIdentity()
      fake.publish({ ...alice, pending: true, pendingPath: "/detail" })
      fake.publish(state("detail", "/detail", { data: { owner: "bob" } }))
      release()
      await navigation
      push(state("item", "/item"))
      expect(keptOf(router)).toEqual([])
    })

    test(`${source} bearer identity change allows a same-instance refresh to be kept, but not across the next change`, async () => {
      const { router, push, fake, traverse } = setup(
        state("list", "/list/1", { data: { owner: "alice" } }),
        { hooks: { list: { keepAlive: { revalidate: false } } } },
      )
      changeIdentity()
      const bob = state("list", "/list/1", { data: { owner: "bob" } })
      fake.publish(bob)
      push(state("detail", "/detail"))
      expect(keptOf(router)).toEqual(["/list/1"])
      await traverse(-1, bob)
      expect(router.snapshot().data).toEqual({ owner: "bob" })
      changeIdentity()
      fake.publish({ ...bob, actionData: { ok: true } })
      push(state("detail", "/detail"))
      expect(keptOf(router)).toEqual([])
    })
  }

  test("an identity signal during a restore does not make its fallback data keepable again", async () => {
    const alice = state("list", "/list/1", { data: { owner: "alice" } })
    const { router, push, fake } = setup(alice)
    push(state("detail", "/detail"))
    fakeHistory.go(-1)
    const release = fake.hold()
    const restoring = router.navigate("/list/1")
    identityChanged()
    // A failed reload republishes the kept response.
    fake.publish(alice)
    release()
    await restoring
    push(state("detail", "/detail"))
    expect(keptOf(router)).toEqual([])
    fakeHistory.go(-1)
    await router.navigate("/list/1")
    expect(router.snapshot().restored).toBeUndefined()
  })

  for (const failed of [false, true]) {
    test(`a new epoch during a restore's reload does not keep its ${failed ? "fallback" : "late"} data`, async () => {
      fakeDocument.cookie = "nifra-epoch=alice"
      const alice = state("list", "/list/1", { data: { owner: "alice" } })
      const { router, push, fake } = setup(alice)
      push(state("detail", "/detail"))
      fakeHistory.go(-1)
      const release = fake.hold()
      const restoring = router.navigate("/list/1")
      // Another tab's sign-in moves the shared cookie; its broadcast has not reached this tab.
      fakeDocument.cookie = "nifra-epoch=bob"
      // A failed reload republishes the kept response.
      fake.publish(failed ? alice : state("list", "/list/1", { data: { owner: "alice-late" } }))
      release()
      await restoring
      expect(fake.navigations).toEqual(["/list/1"])
      push(state("detail", "/detail"))
      expect(keptOf(router)).toEqual([])
    })
  }

  test("another tab's sign-out, identityChanged() and a visible tab's new epoch each drop", () => {
    const { router, push, drops } = setup(state("list", "/list/1"))
    const other = new FakeChannel("nifra-identity-v1")
    push(state("detail", "/detail"))
    other.postMessage("changed")
    expect(drops.map(([reason]) => reason)).toEqual(["identity"])

    push(state("list", "/list/2"))
    push(state("detail", "/detail"))
    identityChanged()
    expect(drops.map(([reason]) => reason)).toEqual(["identity", "identity"])

    push(state("list", "/list/3"))
    push(state("detail", "/detail"))
    fakeDocument.cookie = "nifra-epoch=c"
    dispatchEvent(new Event("visibilitychange"))
    expect(drops.map(([reason]) => reason)).toEqual(["identity", "identity", "identity"])
    expect(router.snapshot().kept).toBeUndefined()
  })

  test("a document entering the back/forward cache drops its kept pages first", () => {
    const { push, drops } = setup(state("list", "/list/1"))
    push(state("detail", "/detail"))
    dispatchEvent(new Event("pagehide"))
    expect(drops).toEqual([])
    const cached = new Event("pagehide")
    Object.defineProperty(cached, "persisted", { value: true })
    dispatchEvent(cached)
    expect(drops.map(([reason]) => reason)).toEqual(["pagehide"])
  })

  test("back to a page that was dropped renders it fresh under its entry's instance", async () => {
    const { router, push, fake } = setup(state("list", "/list/1"))
    const first = router.snapshot().instance
    push(state("detail", "/detail"))
    router.dropKept()
    fakeHistory.go(-1)
    await router.navigate("/list/1")
    expect(fake.navigations).toEqual(["/list/1"])
    fake.publish(state("list", "/list/1"))
    expect(router.snapshot()).toMatchObject({ instance: first, path: "/list/1" })
    expect(router.snapshot().restored).toBeUndefined()
  })

  test("a listener removed from identity changes hears none", () => {
    let heard = 0
    const off = onIdentityChange(() => heard++)
    identityChanged()
    off()
    identityChanged()
    expect(heard).toBe(1)
  })

  test("an entry from an earlier document carries no instance this one knows", () => {
    fakeHistory.entries[0] = { nifraIndex: 0, nifraInstance: "4:elsewhere" }
    const { router } = setup(state("list", "/list/1"))
    expect(router.snapshot().instance).not.toBe("4:elsewhere")
  })
})

// ---- the view tree -------------------------------------------------------------------------------

describe("keepAliveClient over the client router", () => {
  const photoBoundary = { name: "photo", mode: { intercept: "/photos/:id" } } as const
  const unresolved = { photo: { ...photoBoundary, status: "unresolved" } } as const
  // Answers each data request with what was asked for and how often; the page as the envelope a
  // server sends, its intercept boundary unresolved.
  const served = () => {
    const calls: string[] = []
    const fetchData: FetchRouteData = async (path, match) => {
      calls.push(path)
      const n = calls.filter((call) => call === path).length
      return match.routeId === "index"
        ? { v: 1, data: { from: path, n }, boundaries: unresolved }
        : { from: path, n }
    }
    return { calls, fetchData }
  }

  test("a new epoch a render reads, or the tab sees as it shows, reloads the page on screen", async () => {
    const visitor = { now: "alice" }
    const fetchData: FetchRouteData = async () => ({ who: visitor.now })
    const routeHooks: Record<string, ClientRouteHooks> = { index: { keepAlive: true } }
    fakeDocument.cookie = "nifra-epoch=a"
    const keep = keepAliveClient({
      table: { routes: ["index"], layouts: [] },
      routeHooks,
      matchChains: { index: chain("index") },
      fetchData,
    })
    const router = keep.attach(
      createClientRouter({
        patterns: [{ routeId: "index", pattern: "/" }],
        initial: {
          routeId: "index",
          params: {},
          path: "/",
          data: { who: "alice" },
          pending: false,
        },
        fetchData: keep.fetchData,
        routeHooks,
      }),
    )
    const settled = () => new Promise((resolve) => setImmediate(resolve))
    // A response sets the cookie in a task of its own.
    const signIn = async (who: string, epoch: string) => {
      await settled()
      visitor.now = who
      fakeDocument.cookie = `nifra-epoch=${epoch}`
    }
    await signIn("bob", "b")
    router.snapshot()
    await settled()
    expect(router.snapshot().data).toEqual({ who: "bob" })
    await signIn("carol", "c")
    dispatchEvent(new Event("visibilitychange"))
    await settled()
    expect(router.snapshot().data).toEqual({ who: "carol" })
  })

  test("back to a page left with its boundary open shows both again, then reloads both", async () => {
    const server = served()
    const routeHooks: Record<string, ClientRouteHooks> = {
      index: { keepAlive: true, boundaries: [photoBoundary] },
    }
    const keep = keepAliveClient({
      table: { routes: ["index"], layouts: [] },
      routeHooks,
      matchChains: { index: chain("index"), photo: chain("photo"), about: chain("about") },
      fetchData: server.fetchData,
    })
    const router = keep.attach(
      createClientRouter({
        patterns: [
          { routeId: "index", pattern: "/" },
          { routeId: "photo", pattern: "/photos/:id" },
          { routeId: "about", pattern: "/about" },
        ],
        initial: {
          routeId: "index",
          params: {},
          path: "/",
          data: { from: "/", n: 0 },
          boundaries: unresolved,
          pending: false,
        },
        fetchData: keep.fetchData,
        routeHooks,
      }),
    )
    const first = router.snapshot().instance
    fakeHistory.push()
    await router.navigate("/photos/1")
    const open = router.snapshot()
    expect(open).toMatchObject({ path: "/photos/1", instance: first })
    expect(open.intercepted).toEqual({ boundary: "photo", pagePath: "/" })
    fakeHistory.push()
    await router.navigate("/about")
    expect(router.snapshot().routeId).toBe("about")
    expect(router.snapshot().kept?.map((page) => [page.instance, page.state.path])).toEqual([
      [String(first), "/photos/1"],
    ])

    fakeHistory.go(-1)
    const restoring = router.navigate("/photos/1")
    expect(router.snapshot()).toMatchObject({ path: "/photos/1", instance: first, restored: true })
    expect(router.snapshot().boundaries?.photo?.data).toEqual({ from: "/photos/1", n: 1 })
    await restoring
    const back = router.snapshot()
    expect(back).toMatchObject({ routeId: "index", path: "/photos/1", instance: first })
    expect(back.intercepted).toEqual({ boundary: "photo", pagePath: "/" })
    expect(back.restored).toBeUndefined()
    expect(back.data).toEqual({ from: "/", n: 1 })
    expect(back.boundaries?.photo).toMatchObject({
      status: "ready",
      data: { from: "/photos/1", n: 2 },
    })
    expect(server.calls).toEqual(["/photos/1", "/about", "/", "/photos/1"])
  })

  // A `revalidate: false` page whose client loader wraps the server's data once.
  const wrapping = (initial: string) => {
    const calls: string[] = []
    const routeHooks: Record<string, ClientRouteHooks> = {
      list: {
        keepAlive: { revalidate: false },
        clientLoader: async ({ serverLoader }) => ({ wrapped: await serverLoader() }),
      },
    }
    const keep = keepAliveClient({
      table: { routes: ["list"], layouts: [] },
      routeHooks,
      matchChains: { list: chain("list"), about: chain("about") },
      fetchData: async (path) => {
        calls.push(path)
        return { v: 1, data: `raw ${calls.length}` }
      },
    })
    const router = keep.attach(
      createClientRouter({
        patterns: [
          { routeId: "list", pattern: "/list" },
          { routeId: "about", pattern: "/about" },
        ],
        initial: {
          routeId: initial,
          params: {},
          path: `/${initial}`,
          data: "raw 0",
          pending: false,
        },
        fetchData: keep.fetchData,
        routeHooks,
      }),
    )
    return { calls, router }
  }

  test("a client loader's page restored without a reload is built once from its server data", async () => {
    const { calls, router } = wrapping("about")
    fakeHistory.push()
    await router.navigate("/list")
    expect(router.snapshot().data).toEqual({ wrapped: "raw 1" })
    fakeHistory.push()
    await router.navigate("/about")
    fakeHistory.go(-1)
    await router.navigate("/list")
    expect(router.snapshot().data).toEqual({ wrapped: "raw 1" })
    expect(calls).toEqual(["/list", "/about"])

    // The document's own page, wrapped as the router hydrates.
    const hydrated = wrapping("list")
    await hydrated.router.hydrate()
    expect(hydrated.router.snapshot().data).toEqual({ wrapped: "raw 0" })
    fakeHistory.push()
    await hydrated.router.navigate("/about")
    fakeHistory.go(-1)
    await hydrated.router.navigate("/list")
    expect(hydrated.router.snapshot().data).toEqual({ wrapped: "raw 0" })
    expect(hydrated.calls).toEqual(["/about"])
  })

  test("a client loader's page built from data the transport never saw reloads on restore", async () => {
    const { calls, router } = wrapping("about")
    await router.prefetch("/list")
    fakeHistory.push()
    await router.navigate("/list")
    fakeHistory.push()
    await router.navigate("/about")
    fakeHistory.go(-1)
    await router.navigate("/list")
    expect(router.snapshot().data).toEqual({ wrapped: "raw 3" })
    expect(calls).toEqual(["/list", "/about", "/list"])
  })

  test("a reloaded client-loader page records its latest server source for fallback", async () => {
    let listLoads = 0
    let online = true
    const routeHooks: Record<string, ClientRouteHooks> = {
      list: {
        keepAlive: true,
        clientLoader: async ({ serverLoader }) => ({ wrapped: await serverLoader() }),
      },
    }
    const keep = keepAliveClient({
      table: { routes: ["list"], layouts: [] },
      routeHooks,
      matchChains: { list: chain("list"), about: chain("about") },
      fetchData: async (path) => {
        if (path === "/list") {
          const current = ++listLoads
          if (!online) throw new Error("offline")
          return { v: 1, data: `server-${current}` }
        }
        return { v: 1, data: "about" }
      },
    })
    const router = keep.attach(
      createClientRouter({
        patterns: [
          { routeId: "list", pattern: "/list" },
          { routeId: "about", pattern: "/about" },
        ],
        initial: {
          routeId: "about",
          params: {},
          path: "/about",
          data: "about",
          pending: false,
        },
        fetchData: keep.fetchData,
        routeHooks,
      }),
    )

    fakeHistory.push()
    await router.navigate("/list")
    fakeHistory.push()
    await router.navigate("/about")
    fakeHistory.go(-1)
    await router.navigate("/list")
    expect(router.snapshot().data).toEqual({ wrapped: "server-2" })

    fakeHistory.push()
    await router.navigate("/about")
    online = false
    fakeHistory.go(-1)
    await router.navigate("/list")
    expect(router.snapshot().data).toEqual({ wrapped: "server-2" })
    expect(listLoads).toBe(3)
  })
})

describe("slotTree", () => {
  const table = { routes: ["list", "item"], layouts: ["shop/_layout"] }
  const kept = (instance: string, routeId: string, path: string) => ({
    instance,
    state: state(routeId, path),
  })

  test("one page: its layouts, then the page in its wrappers", () => {
    const tree = slotTree({ ...state("list", "/list/1"), instance: "1:d" }, CHAINS, table)
    expect(tree).toEqual([
      {
        key: "_layout",
        depth: 0,
        state: expect.any(Object),
        hidden: false,
        wrapped: false,
        children: [
          { key: "\u00001:d", depth: 1, state: expect.any(Object), hidden: false, wrapped: true },
        ],
      },
    ])
  })

  test("kept pages sit beside the page on screen in the order they were made", () => {
    const active = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [kept("2:d", "item", "/shop/b"), kept("1:d", "list", "/list/1")],
    }
    const [root] = slotTree(active, CHAINS, table)
    expect(root?.state).toBe(active)
    expect(root?.children?.map((node) => [node.key, node.hidden, node.wrapped])).toEqual([
      ["\u00001:d", true, true],
      ["shop/_layout", true, true],
      ["\u00003:d", false, false],
    ])
  })

  test("a layout only kept pages share renders from the one shown most recently", () => {
    const active = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [kept("1:d", "item", "/shop/a"), kept("2:d", "item", "/shop/b")],
    }
    const shop = slotTree(active, CHAINS, table)[0]?.children?.[0]
    expect(shop?.state.path).toBe("/shop/b")
    expect(shop?.children?.map((node) => node.key)).toEqual(["\u00001:d", "\u00002:d"])
  })

  test("an unchanged node keeps its identity; a changed one is new", () => {
    const active = {
      ...state("list", "/list/1"),
      instance: "2:d",
      kept: [kept("1:d", "item", "/a")],
    }
    const first = slotTree(active, CHAINS, table)
    const again = slotTree(active, CHAINS, table, first)
    expect(again[0]).toBe(first[0])
    const moved = slotTree({ ...active, instance: "3:d" }, CHAINS, table, first)
    expect(moved[0]).not.toBe(first[0])
    expect(moved[0]?.children?.[0]).toBe(first[0]?.children?.[0])
  })

  test("members with equal order fall back to key order", () => {
    const asc = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [kept("2:a", "list", "/list/a"), kept("2:b", "list", "/list/b")],
    }
    expect(slotTree(asc, CHAINS, table)[0]?.children?.map((node) => node.key)).toEqual([
      "\u00002:a",
      "\u00002:b",
      "\u00003:d",
    ])
    const desc = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [kept("2:b", "list", "/list/b"), kept("2:a", "list", "/list/a")],
    }
    expect(slotTree(desc, CHAINS, table)[0]?.children?.map((node) => node.key)).toEqual([
      "\u00002:a",
      "\u00002:b",
      "\u00003:d",
    ])
  })

  test("the loading view has its own key, and a route without a chain is its own leaf", () => {
    const tree = slotTree(state("unknown", "/x"), {}, table)
    expect(tree.map((node) => [node.key, node.wrapped])).toEqual([["\u0000loading", false]])
  })

  test("members are ordered by their numeric instance, not by key", () => {
    const active = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [kept("10:d", "list", "/list/10"), kept("2:d", "list", "/list/2")],
    }
    const [root] = slotTree(active, CHAINS, table)
    expect(root?.children?.map((node) => node.key)).toEqual([
      "\u00002:d",
      "\u00003:d",
      "\u000010:d",
    ])
  })

  test("an instance with no number orders after every numbered one", () => {
    const active = {
      ...state("detail", "/detail"),
      instance: "2:d",
      kept: [kept("zd", "list", "/list/z"), kept("1:d", "list", "/list/1")],
    }
    const [root] = slotTree(active, CHAINS, table)
    expect(root?.children?.map((node) => node.key)).toEqual(["\u00001:d", "\u00002:d", "\u0000zd"])
  })

  test("a layout's state comes from its most recently shown member, whichever sorts first", () => {
    const active = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [kept("2:d", "item", "/shop/b"), kept("1:d", "item", "/shop/a")],
    }
    const shop = slotTree(active, CHAINS, table)[0]?.children?.[0]
    expect(shop?.key).toBe("shop/_layout")
    expect(shop?.state.path).toBe("/shop/a")
  })

  test("a page's leaf is the end of its chain, not its route id", () => {
    const tree = slotTree(
      { ...state("list", "/list/1"), instance: "1:d" },
      { list: chain("_layout", "otherLeaf") },
      { routes: ["otherLeaf"], layouts: ["_layout"] },
    )
    expect(tree[0]?.children?.[0]?.wrapped).toBe(true)
  })

  test("reuse keeps identity only when state, wrapped, and depth all stand", () => {
    const firstState = { ...state("list", "/list/1"), instance: "1:d" }
    const first = slotTree(firstState, CHAINS, table)
    expect(slotTree(firstState, CHAINS, table, first)[0]).toBe(first[0])

    const secondState = { ...state("list", "/list/2"), instance: "1:d" }
    const second = slotTree(secondState, CHAINS, table, first)
    expect(second[0]).not.toBe(first[0])
    expect(second[0]?.children?.[0]?.state).toBe(secondState)

    const unwrapped = slotTree(
      firstState,
      CHAINS,
      {
        routes: [],
        layouts: ["shop/_layout"],
      },
      first,
    )
    expect(unwrapped[0]?.children?.[0]?.wrapped).toBe(false)
    expect(unwrapped[0]?.children?.[0]).not.toBe(first[0]?.children?.[0])

    const deep = slotTree(
      firstState,
      { ...CHAINS, list: chain("_layout", "shop/_layout", "list") },
      table,
      first,
    )
    expect(deep[0]?.children?.[0]?.children?.[0]?.depth).toBe(2)
  })

  test("reuse returns a fresh layout when a child changed or a child arrived", () => {
    const k1 = kept("1:d", "item", "/shop/a")
    const k2 = kept("2:d", "item", "/shop/b")
    const activeA = {
      ...state("detail", "/detail"),
      instance: "3:d",
      kept: [k1, k2],
    }
    const treeA = slotTree(activeA, CHAINS, table)
    const shopA = treeA[0]?.children?.[0]

    const k1b = { instance: "1:d", state: state("item", "/shop/a2") }
    const treeB = slotTree({ ...activeA, kept: [k1b, k2] }, CHAINS, table, treeA)
    const shopB = treeB[0]?.children?.[0]
    expect(shopB).not.toBe(shopA)
    expect(shopB?.children?.[0]).not.toBe(shopA?.children?.[0])
    expect(shopB?.children?.[1]).toBe(shopA?.children?.[1])

    const treeC = slotTree(
      { ...activeA, kept: [kept("4:d", "item", "/shop/c"), k1, k2] },
      CHAINS,
      table,
      treeA,
    )
    expect(treeC[0]?.children?.[0]?.children).toHaveLength(3)
    expect(treeC[0]?.children?.[0]).not.toBe(shopA)
  })
})

describe("keepAliveTable", () => {
  const load = () => async (): Promise<RouteModule> => ({ default: () => null })

  test("no keepAlive route, no table", () => {
    expect(keepAliveTable(buildManifest(["index.tsx"], load))).toBeUndefined()
  })

  test("a layout is wrapped where another chain shares what is above it and not it", () => {
    const manifest = buildManifest(
      [
        "_layout.tsx",
        "index.tsx",
        "_404.tsx",
        "shop/_layout.tsx",
        "shop/[item].tsx",
        "shop/_loading.tsx",
        "shop/deals/_layout.tsx",
        "shop/deals/index.tsx",
      ],
      load,
      { keepAlive: ["shop/[item].tsx", "shop/deals/index.tsx"] },
    )
    const table = keepAliveTable(manifest)
    expect(table?.routes).toEqual(["shop/[item]", "shop/deals/index"])
    expect(table?.layouts).toEqual(["shop/_layout", "shop/deals/_layout"])
    expect(
      slotDepths(table ?? { routes: [], layouts: [] }, ["_layout", "shop/_layout"], "shop/[item]"),
    ).toEqual([1, 2])
    expect(slotDepths(table ?? { routes: [], layouts: [] }, ["_layout"], undefined)).toEqual([])
  })
})

// ---- the DOM half --------------------------------------------------------------------------------

class FakeElement {
  children: FakeElement[] = []
  parent: FakeElement | null = null
  scrollTop = 0
  scrollLeft = 0
  readonly events: string[] = []
  focused = 0
  readonly focusArgs: unknown[] = []
  constructor(
    readonly tagName: string,
    readonly id = "",
    readonly classes: readonly string[] = [],
  ) {}
  get parentElement(): FakeElement | null {
    return this.parent
  }
  get parentNode(): FakeElement | null {
    return this.parent
  }
  get nextSibling(): FakeElement | null {
    if (this.parent === null) return null
    return this.parent.children[this.parent.children.indexOf(this) + 1] ?? null
  }
  get isConnected(): boolean {
    let node: FakeElement | null = this
    while (node.parent !== null) node = node.parent
    return node.tagName === "HTML"
  }
  append(...nodes: FakeElement[]): this {
    for (const node of nodes) this.insertBefore(node, null)
    return this
  }
  insertBefore(node: FakeElement, before: FakeElement | null): void {
    node.remove()
    node.parent = this
    const at = before === null ? -1 : this.children.indexOf(before)
    if (at === -1) this.children.push(node)
    else this.children.splice(at, 0, node)
  }
  remove(): void {
    if (this.parent === null) return
    this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
  contains(node: unknown): boolean {
    for (let at = node instanceof FakeElement ? node : null; at !== null; at = at.parent)
      if (at === this) return true
    return false
  }
  querySelectorAll(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.querySelectorAll()])
  }
  dispatchEvent(event: Event): boolean {
    this.events.push(event.type)
    return true
  }
  focus(...args: unknown[]): void {
    this.focused++
    this.focusArgs.push(args[0])
  }
  // Tags, `#id`, `.class` and `*` compounds, with pseudo-classes ignored, are all a test needs.
  matches(selector: string): boolean {
    if (selector.includes("!")) throw new SyntaxError(selector)
    const bare = selector.replace(/:[a-z-]+(\([^)]*\))?/g, "")
    if (bare === "" || bare === "*") return true
    return (bare.match(/[#.]?[\w-]+|\*/g) ?? []).every((part) =>
      part.startsWith("#")
        ? this.id === part.slice(1)
        : part.startsWith(".")
          ? this.classes.includes(part.slice(1))
          : part === "*" || part.toUpperCase() === this.tagName,
    )
  }
  closest(selector: string): FakeElement | null {
    for (let at: FakeElement | null = this; at !== null; at = at.parent)
      if (at.matches(selector)) return at
    return null
  }
}

// biome-ignore lint/plugin/noChainedTypeAssertions: a FakeElement is not an Element, only a stand-in for one
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: it implements every member slot parking and the CSS check read or call
const asElement = (element: FakeElement): Element => element as unknown as Element

describe("createSlotParking", () => {
  const node = (key: string, hidden: boolean): SlotNode => ({
    key,
    depth: 1,
    state: state("list", "/list"),
    hidden,
    wrapped: true,
  })

  test("in development, the router lists its kept pages, with the nodes each one's slot renders", () => {
    const listed = (): readonly KeptPageInfo[] => {
      const source: unknown = Reflect.get(globalThis, KEPT_PAGES_GLOBAL)
      if (typeof source !== "object" || source === null || !("pages" in source)) return []
      return typeof source.pages === "function" ? source.pages() : []
    }
    const clock = spyOn(Date, "now").mockReturnValue(1_000)
    try {
      const { router, push } = setup(state("list", "/list/1"))
      push(state("detail", "/detail"))
      const instance = router.snapshot().kept?.[0]?.instance ?? ""
      const parking = createSlotParking()
      const page = new FakeElement("DIV").append(new FakeElement("P").append(new FakeElement("B")))
      parking.page(`\0${instance}`)(asElement(page))
      clock.mockReturnValue(4_500)
      expect(listed()).toEqual([
        { instance, path: "/list/1", routeId: "list", hiddenFor: 3_500, nodes: 3 },
      ])
      // The slot left the view: its count goes with it.
      parking.after([])
      expect(listed()[0]?.nodes).toBeUndefined()
    } finally {
      clock.mockRestore()
      Reflect.deleteProperty(globalThis, KEPT_PAGES_GLOBAL)
    }
  })

  test("parks a hidden slot and puts it back with its scroll offsets and focus", () => {
    const html = new FakeElement("HTML")
    const main = new FakeElement("MAIN")
    const entry = new FakeElement("DIV")
    const page = new FakeElement("DIV")
    const inner = new FakeElement("DIV")
    const input = new FakeElement("INPUT")
    html.append(main.append(entry.append(page.append(inner.append(input)))))
    const parking = createSlotParking()
    expect(parking.entry("k")).toBe(parking.entry("k"))
    parking.entry("k")(asElement(entry))
    parking.page("k")(asElement(page))
    parking.after([node("k", false)])

    inner.scrollTop = 40
    page.scrollLeft = 5
    fakeDocument.activeElement = input
    parking.before([node("k", true)])
    // Before the router publishes what hides it, while the page is still in the document.
    expect([page.events, entry.children]).toEqual([[PAGE_HIDE_EVENT], [page]])
    // React detaches refs inside a hidden Activity: the page stays known.
    parking.page("k")(null)
    parking.after([node("k", true)])
    expect(entry.children).toEqual([])
    expect(page.events).toEqual([PAGE_HIDE_EVENT])
    parking.after([node("k", true)])
    expect(page.events).toEqual([PAGE_HIDE_EVENT])

    inner.scrollTop = 0
    page.scrollLeft = 0
    parking.before([node("k", false)])
    expect(entry.children).toEqual([page])
    parking.after([node("k", false)])
    expect([inner.scrollTop, page.scrollLeft, input.focused]).toEqual([40, 5, 1])
    expect(page.events).toEqual([PAGE_HIDE_EVENT, PAGE_SHOW_EVENT])
  })

  test("a slot shown again before it was parked is told so before the render", () => {
    const entry = new FakeElement("DIV")
    const page = new FakeElement("DIV")
    new FakeElement("HTML").append(entry.append(page))
    const parking = createSlotParking()
    parking.entry("k")(asElement(entry))
    parking.page("k")(asElement(page))
    parking.after([node("k", false)])
    parking.before([node("k", true)])
    parking.before([node("k", true)])
    parking.before([node("k", false)])
    expect(page.events).toEqual([PAGE_HIDE_EVENT, PAGE_SHOW_EVENT])
    parking.after([node("k", false)])
    expect([page.events, entry.children]).toEqual([[PAGE_HIDE_EVENT, PAGE_SHOW_EVENT], [page]])
  })

  test("a slot hidden in the same render that hides it remembers its offsets then", () => {
    const html = new FakeElement("HTML")
    const entry = new FakeElement("DIV")
    const page = new FakeElement("DIV")
    const scroller = new FakeElement("DIV")
    html.append(entry.append(page.append(scroller)))
    const parking = createSlotParking()
    parking.entry("k")(asElement(entry))
    parking.page("k")(asElement(page))
    parking.after([node("k", false)])
    scroller.scrollTop = 7
    parking.after([node("k", true)])
    scroller.scrollTop = 0
    parking.after([node("k", false)])
    expect(scroller.scrollTop).toBe(7)
  })

  test("a slot that leaves the tree is forgotten; one without elements is skipped", () => {
    const parking = createSlotParking()
    const ref = parking.entry("k")
    ref(asElement(new FakeElement("DIV")))
    parking.after([node("k", false), node("missing", true)])
    parking.after([])
    expect(parking.entry("k")).not.toBe(ref)
    parking.before([node("unknown", false)])
  })
})

describe("checkSlotCss", () => {
  class FakeStyleRule {
    constructor(readonly selectorText: string) {}
  }
  const savedRule = Reflect.get(globalThis, "CSSStyleRule")
  beforeEach(() => {
    Reflect.set(globalThis, "CSSStyleRule", FakeStyleRule)
  })
  afterEach(() => {
    Reflect.set(globalThis, "CSSStyleRule", savedRule)
  })

  const layout = () => {
    const main = new FakeElement("MAIN", "main")
    const entry = new FakeElement("DIV")
    const page = new FakeElement("DIV")
    const section = new FakeElement("SECTION", "", ["list-page"])
    main.append(entry.append(page.append(section)))
    return { main, entry, page }
  }
  const sheets = (...lists: unknown[][]) =>
    lists.map((rules, i) => ({ href: i === 0 ? null : `/s${i}.css`, cssRules: rules }))

  test("reports each selector the wrappers stop matching, once", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const { entry, page } = layout()
      fakeDocument.styleSheets = [
        ...sheets(
          [
            new FakeStyleRule("#main > .list-page, main section"),
            new FakeStyleRule(".list-page:first-child"),
            { cssRules: [new FakeStyleRule("main:has(> section)")] },
            new FakeStyleRule("[data-x='a,b'] > p"),
            new FakeStyleRule("main > !bad"),
          ],
          [new FakeStyleRule("main > .list-page")],
        ),
        {
          href: "https://cdn.test/x.css",
          get cssRules(): never {
            throw new Error("cross-origin")
          },
        },
      ]
      checkSlotCss(asElement(entry), asElement(page))
      checkSlotCss(asElement(entry), asElement(page))
      const reported = warn.mock.calls.map((call) => String(call[0]))
      expect(reported).toHaveLength(4)
      expect(
        reported.every((line) => line.startsWith("[nifra/web] NIFRA_KEEPALIVE_DIRECT_CHILD_CSS:")),
      ).toBe(true)
      expect(reported[0]).toContain('"#main > .list-page"')
      expect(reported[0]).toContain("direct child of <main>")
      expect(reported[1]).toContain('".list-page:first-child"')
      expect(reported[2]).toContain('"main:has(> section)"')
      expect(reported[3]).toContain('"main > .list-page" (/s1.css)')
    } finally {
      warn.mockRestore()
    }
  })

  test("a slot outside the document or with nothing in it is not checked", () => {
    const entry = new FakeElement("DIV")
    checkSlotCss(asElement(entry), asElement(new FakeElement("DIV")))
    const { entry: placed } = layout()
    checkSlotCss(asElement(placed), asElement(new FakeElement("DIV")))
  })

  test("a slot first rendered hidden is checked when it becomes visible", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const main = new FakeElement("MAIN")
      const entry = new FakeElement("DIV")
      const page = new FakeElement("DIV")
      const section = new FakeElement("SECTION", "", ["first-parked"])
      main.append(entry.append(page.append(section)))
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main > .first-parked")])
      const key = "first-hidden"
      const hidden: SlotNode = {
        key,
        depth: 1,
        state: state("list", "/list"),
        hidden: true,
        wrapped: true,
      }
      const parking = createSlotParking()
      parking.entry(key)(asElement(entry))
      parking.page(key)(asElement(page))
      parking.after([hidden])
      parking.after([{ ...hidden, hidden: false }])
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        expect.stringContaining('selector "main > .first-parked"'),
      ])
    } finally {
      warn.mockRestore()
    }
  })

  test("scrollOffsets, rememberView, and CSS breaksAround bracket/combinator/closest edges", () => {
    // rememberView restores only connected elements' scrollTop/scrollLeft and focus inside elements
    const html = new FakeElement("HTML")
    const parent = new FakeElement("DIV", "root")
    parent.scrollLeft = 12
    parent.scrollTop = 0
    const child = new FakeElement("INPUT", "inp")
    child.scrollTop = 25
    child.scrollLeft = 0
    const outside = new FakeElement("BUTTON", "out")
    html.append(parent.append(child), outside)
    fakeDocument.activeElement = child
    const view = rememberView([asElement(parent)])
    parent.scrollLeft = 0
    child.scrollTop = 0
    view.restore()
    expect(parent.scrollLeft).toBe(12)
    expect(child.scrollTop).toBe(25)

    // When activeElement is outside `elements`, or elements disconnect before restore, skip them
    fakeDocument.activeElement = outside
    const htmlDisc = new FakeElement("HTML")
    const disconnected = new FakeElement("DIV", "disc")
    disconnected.scrollTop = 9
    htmlDisc.append(disconnected)
    const viewDisc = rememberView([asElement(disconnected)])
    htmlDisc.children = []
    disconnected.parent = null
    disconnected.scrollTop = 0
    viewDisc.restore()
    expect(disconnected.scrollTop).toBe(0)

    // breaksAround: multi-part prefix (`section main > ...`), bracket attribute `[data-a=1]`, and `parent.closest(prefix)`
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const outer = new FakeElement("SECTION", "sec")
      const main = new FakeElement("MAIN", "main")
      const entry = new FakeElement("DIV")
      const page = new FakeElement("DIV")
      const item = new FakeElement("P", "", ["card"])
      outer.append(main.append(entry.append(page.append(item))))
      fakeDocument.styleSheets = sheets([
        new FakeStyleRule("#sec #main > [data-x=1]"),
        new FakeStyleRule("#sec .card:nth-child(2)"),
      ])
      checkSlotCss(asElement(entry), asElement(page))
      const reported = warn.mock.calls.map((call) => String(call[0]))
      expect(reported.some((s) => s.includes('"#sec .card:nth-child(2)"'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  const zapLayout = () => {
    const main = new FakeElement("MAIN", "zap-main")
    const entry = new FakeElement("DIV")
    const page = new FakeElement("DIV")
    const section = new FakeElement("SECTION", "", ["zap-page"])
    main.append(entry.append(page.append(section)))
    return { main, entry, page }
  }
  const reportedSelectors = () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    return {
      warn,
      run: (entry: FakeElement, page: FakeElement) => {
        checkSlotCss(asElement(entry), asElement(page))
        return warn.mock.calls.map((call) => String(call[0]))
      },
    }
  }

  test("selector lists split after the comma, and commas inside parentheses stay", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([
        new FakeStyleRule("main section, #zap-main > .zap-page"),
        new FakeStyleRule("main > :is(.zap-page, .other)"),
      ])
      const reported = run(entry, page)
      expect(reported).toHaveLength(2)
      expect(reported[0]).toContain('"#zap-main > .zap-page"')
      expect(reported[0]).not.toContain('", #zap-main')
      expect(reported[1]).toContain('"main > :is(.zap-page, .other)"')
    } finally {
      warn.mockRestore()
    }
  })

  test("a list continuing after a parenthesised selector still splits", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([
        new FakeStyleRule("main > :is(.zap-page, .another), #zap-main > section.zap-page"),
      ])
      const reported = run(entry, page)
      expect(reported).toHaveLength(2)
      expect(reported[0]).toContain('"main > :is(.zap-page, .another)"')
      expect(reported[1]).toContain('"#zap-main > section.zap-page"')
    } finally {
      warn.mockRestore()
    }
  })

  test("an unbalanced parenthesis swallows the rest of the selector silently", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main > .zap-page:is(")])
      expect(run(entry, page)).toHaveLength(0)
    } finally {
      warn.mockRestore()
    }
  })

  test("combinators without spaces still separate compounds", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main>.zap-page:first-child")])
      const reported = run(entry, page)
      expect(reported).toHaveLength(1)
      expect(reported[0]).toContain('"main>.zap-page:first-child"')
    } finally {
      warn.mockRestore()
    }
  })

  test("a prefix that misses the parent stays silent, compound by compound", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main>article>.zap-page:first-child")])
      expect(run(entry, page)).toHaveLength(0)
    } finally {
      warn.mockRestore()
    }
  })

  test("a :has() with no argument still reads its owner", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main:has(>)")])
      expect(run(entry, page)).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })

  test("a rule without cssRules is skipped, not recursed into", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([{}], [new FakeStyleRule("main > .zap-page")])
      expect(() => run(entry, page)).not.toThrow()
      expect(warn.mock.calls).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })

  test("a slot with no parent element is not checked, however it is written", () => {
    const { warn, run } = reportedSelectors()
    try {
      const entry = new FakeElement("DIV")
      const page = new FakeElement("DIV")
      page.append(new FakeElement("SECTION", "", ["zap-page"]))
      entry.append(page)
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main .zap-page:first-child")])
      expect(() => run(entry, page)).not.toThrow()
      expect(warn.mock.calls).toHaveLength(0)
    } finally {
      warn.mockRestore()
    }
  })

  test("without a document there is nothing to check", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets([new FakeStyleRule("main > .zap-page")])
      Reflect.set(globalThis, "document", undefined)
      expect(() => run(entry, page)).not.toThrow()
      expect(warn.mock.calls).toHaveLength(0)
    } finally {
      Reflect.set(globalThis, "document", fakeDocument)
      warn.mockRestore()
    }
  })

  test("the stylesheet suffix names href sheets and not inline ones", () => {
    const { warn, run } = reportedSelectors()
    try {
      const { entry, page } = zapLayout()
      fakeDocument.styleSheets = sheets(
        [new FakeStyleRule("section.zap-page:first-child")],
        [new FakeStyleRule("main > section.zap-page")],
      )
      const reported = run(entry, page)
      expect(reported).toHaveLength(2)
      expect(reported[0]).not.toContain(" (/s1.css)")
      expect(reported[0]).not.toContain("(null)")
      expect(reported[1]).toContain(" (/s1.css)")
    } finally {
      warn.mockRestore()
    }
  })

  test("rememberView restores both axes, leaves unrecorded scroll alone, and refocuses inside", () => {
    const html = new FakeElement("HTML")
    const parent = new FakeElement("DIV", "root")
    parent.scrollTop = 5
    parent.scrollLeft = 7
    const child = new FakeElement("INPUT", "inp")
    child.scrollTop = 3
    child.scrollLeft = 4
    const outside = new FakeElement("BUTTON", "out")
    html.append(parent.append(child), outside)

    fakeDocument.activeElement = child
    const view = rememberView([asElement(parent)])
    parent.scrollTop = 0
    parent.scrollLeft = 0
    child.scrollTop = 0
    child.scrollLeft = 0
    child.focused = 0
    view.restore()
    expect([parent.scrollTop, parent.scrollLeft, child.scrollTop, child.scrollLeft]).toEqual([
      5, 7, 3, 4,
    ])
    expect(child.focused).toBe(1)
    expect(child.focusArgs[0]).toEqual({ preventScroll: true })

    // Focus outside the remembered elements is not stolen back.
    fakeDocument.activeElement = outside
    const view2 = rememberView([asElement(parent)])
    outside.focused = 0
    child.focused = 0
    view2.restore()
    expect(outside.focused).toBe(0)
    expect(child.focused).toBe(0)

    // Offsets that were zero when remembered are not written back over later scroll.
    parent.scrollTop = 0
    parent.scrollLeft = 0
    child.scrollTop = 0
    child.scrollLeft = 0
    const view3 = rememberView([asElement(parent)])
    parent.scrollTop = 9
    child.scrollLeft = 8
    view3.restore()
    expect(parent.scrollTop).toBe(9)
    expect(child.scrollLeft).toBe(8)
  })
})
