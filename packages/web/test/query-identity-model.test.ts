/**
 * Bounded model check of visitor isolation: every order of the events below, up to a depth, run
 * against the real query client. No read may show a value fetched for another visitor.
 *
 * Each order is replayed from scratch because the client's state is private, and reading is observed
 * only after the last event: a read detects a new epoch cookie, so reading between events would hide
 * the orders where nothing read in time.
 *
 * The sweep stops at a depth cheap enough for every run; NIFRA_MODEL_DEPTH raises it. An order found
 * only by a deeper run is pinned by name below.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { identityChanged } from "../src/identity.ts"
import {
  createMutation,
  createQueryClient,
  type InfiniteData,
  type MutationState,
  type QueryState,
  queryKey,
} from "../src/query.ts"

const DEPTH = Number(process.env.NIFRA_MODEL_DEPTH ?? 4)
const CLIENTS = Symbol.for("nifra.web.queryClients")
const LISTENERS = Symbol.for("nifra.identity.listeners")
const CHANNEL = Symbol.for("nifra.identity.channel")

/** A value or error carrying the visitor it was fetched for. */
interface Tagged {
  readonly who: number
}

interface Flight {
  readonly land: () => void
  readonly fail: () => void
}

interface World {
  visitor: number
  clock: number
}

interface Scenario {
  /** `false` when the event cannot happen here, which ends this order. */
  readonly apply: (event: string) => boolean
  /** One way of looking at the client; returns what it saw that belongs to someone else. */
  readonly observers: Record<string, () => Promise<readonly Tagged[]> | readonly Tagged[]>
  readonly dispose?: () => void
}

type Create = (world: World, order: readonly string[]) => Scenario

const drain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const ignore = (): void => {}

let epoch = 0
const rotateCookie = (): void => {
  Reflect.set(globalThis, "document", { cookie: `nifra-epoch=${++epoch}` })
}
const signIn = (world: World): void => {
  world.visitor++
  identityChanged()
}
const cookieSignIn = (world: World): void => {
  world.visitor++
  rotateCookie()
}

const flightQueue = (world: World) => {
  const flights: Flight[] = []
  return {
    flights,
    fetch: (): Promise<Tagged> => {
      const who = world.visitor
      return new Promise<Tagged>((resolve, reject) => {
        flights.push({ land: () => resolve({ who }), fail: () => reject({ who }) })
      })
    },
    /** The delivery events: any order of answers, failures, and an answer racing a sign-in. */
    deliver: (event: string): boolean => {
      if (event === "landNewest") {
        if (flights.length < 2) return false
        flights.pop()?.land()
        return true
      }
      const flight = flights.shift()
      if (flight === undefined) return false
      if (event === "fail") flight.fail()
      else flight.land()
      if (event === "landThenSignIn") signIn(world)
      return true
    },
  }
}

const tagged = (...values: unknown[]): Tagged[] =>
  values.filter((value): value is Tagged => value !== undefined && value !== null)

const KEY = queryKey<Tagged>(["profile"])
const all = { shouldDehydrateQuery: () => true }

const queryScenario: Create = (world, order) => {
  const client = createQueryClient({ now: () => world.clock })
  const { fetch, deliver } = flightQueue(world)
  const handle = client.query(KEY, fetch)
  let unmount: (() => void) | undefined
  let rendered: QueryState<Tagged> | undefined
  const render = (): void => {
    rendered = handle.snapshot()
  }
  const onScreen = (): Tagged[] =>
    unmount === undefined ? [] : tagged(rendered?.data, rendered?.error)
  const observers: Scenario["observers"] = {
    getQueryData: () => tagged(client.getQueryData(KEY)),
    snapshot: () => {
      const state = handle.snapshot()
      return tagged(state.data, state.error)
    },
    newComponent: () => {
      const state = client.query(KEY, fetch).snapshot()
      return tagged(state.data, state.error)
    },
    dehydrate: () => tagged(...client.dehydrate(all).queries.map((query) => query.data)),
    screenAfterRead: async () => {
      client.getQueryData(KEY)
      await drain()
      return onScreen()
    },
  }
  // `identityChanged()` tells mounted queries itself; a cookie waits for the next read.
  if (!order.includes("cookie")) observers.screen = onScreen
  return {
    observers,
    apply: (event) => {
      switch (event) {
        case "mount":
          if (unmount !== undefined) return false
          unmount = handle.subscribe(render)
          render()
          return true
        case "unmount":
          if (unmount === undefined) return false
          unmount()
          unmount = undefined
          return true
        case "fetch":
          handle.fetch().catch(ignore)
          return true
        case "invalidate":
          client.invalidateQueries(KEY)
          return true
        case "write":
          client.setQueryData(KEY, { who: world.visitor })
          return true
        case "read":
          handle.snapshot()
          return true
        case "gc":
          world.clock += 6 * 60_000
          client.query(["other"], fetch)
          return true
        case "signIn":
          signIn(world)
          return true
        case "cookie":
          cookieSignIn(world)
          return true
        default:
          return deliver(event)
      }
    },
  }
}

const PAGES = ["feed"]

const infiniteScenario: Create = (world, order) => {
  const client = createQueryClient({ now: () => world.clock })
  const { fetch, deliver } = flightQueue(world)
  const handle = client.infiniteQuery<Tagged, number>(PAGES, fetch, {
    initialPageParam: 0,
    getNextPageParam: (_last, pages) => pages.length,
  })
  let unmount: (() => void) | undefined
  let rendered: QueryState<InfiniteData<Tagged, number>> | undefined
  const render = (): void => {
    rendered = handle.snapshot()
  }
  const seen = (state: QueryState<InfiniteData<Tagged, number>> | undefined): Tagged[] =>
    tagged(...(state?.data?.pages ?? []), state?.error)
  const observers: Scenario["observers"] = {
    snapshot: () => seen(handle.snapshot()),
    dehydrate: () =>
      tagged(...(client.dehydrate(all).infiniteQueries ?? []).flatMap((query) => query.data.pages)),
    screenAfterRead: async () => {
      client.getQueryData(KEY)
      await drain()
      return unmount === undefined ? [] : seen(rendered)
    },
  }
  if (!order.includes("cookie")) {
    observers.screen = () => (unmount === undefined ? [] : seen(rendered))
  }
  return {
    observers,
    apply: (event) => {
      switch (event) {
        case "mount":
          if (unmount !== undefined) return false
          unmount = handle.subscribe(render)
          render()
          return true
        case "unmount":
          if (unmount === undefined) return false
          unmount()
          unmount = undefined
          return true
        case "fetch":
          handle.fetch().catch(ignore)
          return true
        case "nextPage":
          handle.fetchNextPage().catch(ignore)
          return true
        case "previousPage":
          handle.fetchPreviousPage().catch(ignore)
          return true
        case "invalidate":
          client.invalidateQueries(PAGES)
          return true
        case "gc":
          world.clock += 6 * 60_000
          client.query(["other"], fetch)
          return true
        case "signIn":
          signIn(world)
          return true
        case "cookie":
          cookieSignIn(world)
          return true
        default:
          return deliver(event)
      }
    },
  }
}

const mutationScenario: Create = (world, order) => {
  const { fetch, deliver } = flightQueue(world)
  const mutation = createMutation<Tagged, Tagged>(fetch)
  let unmount: (() => void) | undefined
  let rendered: MutationState<Tagged, Tagged> | undefined
  const render = (): void => {
    rendered = mutation.snapshot()
  }
  const seen = (state: MutationState<Tagged, Tagged> | undefined): Tagged[] =>
    tagged(state?.data, state?.error, state?.variables)
  const observers: Scenario["observers"] = { snapshot: () => seen(mutation.snapshot()) }
  if (!order.includes("cookie")) {
    observers.screen = () => (unmount === undefined ? [] : seen(rendered))
  }
  return {
    observers,
    dispose: () => {
      unmount?.()
      mutation.cancel()
    },
    apply: (event) => {
      switch (event) {
        case "mount":
          if (unmount !== undefined) return false
          unmount = mutation.subscribe(render)
          render()
          return true
        case "unmount":
          if (unmount === undefined) return false
          unmount()
          unmount = undefined
          return true
        case "mutate":
          mutation.mutate({ who: world.visitor }).catch(ignore)
          return true
        case "signIn":
          signIn(world)
          return true
        case "cookie":
          cookieSignIn(world)
          return true
        default:
          return deliver(event)
      }
    },
  }
}

interface Run {
  readonly scenario: Scenario
  readonly world: World
}

/** Replay `order` on a fresh client, or `undefined` when one of its events cannot happen. */
async function replay(create: Create, order: readonly string[]): Promise<Run | undefined> {
  Reflect.deleteProperty(globalThis, CLIENTS)
  rotateCookie()
  await drain()
  const world: World = { visitor: 0, clock: 0 }
  const scenario = create(world, order)
  for (const event of order) {
    if (!scenario.apply(event)) {
      scenario.dispose?.()
      return undefined
    }
    await drain()
  }
  return { scenario, world }
}

/** The observers of `order` that see another visitor's value, or `undefined` when it cannot happen. */
async function leaksIn(create: Create, order: readonly string[]): Promise<string[] | undefined> {
  const first = await replay(create, order)
  if (first === undefined) return undefined
  const names = Object.keys(first.scenario.observers)
  first.scenario.dispose?.()
  const leaks: string[] = []
  for (const name of names) {
    const run = await replay(create, order)
    if (run === undefined) continue
    const seen = await run.scenario.observers[name]?.()
    if (seen?.some((value) => value.who !== run.world.visitor) === true) leaks.push(name)
    run.scenario.dispose?.()
  }
  return leaks
}

/** Breadth first, so the first leak found is a shortest one. */
async function explore(create: Create, events: readonly string[], depth: number) {
  let frontier: string[][] = [[]]
  for (let length = 1; length <= depth; length++) {
    const next: string[][] = []
    for (const prefix of frontier) {
      for (const event of events) {
        const order = [...prefix, event]
        const leaks = await leaksIn(create, order)
        if (leaks === undefined) continue
        if (leaks.length > 0) return `${order.join(" > ")} => ${leaks.join(", ")}`
        next.push(order)
      }
    }
    frontier = next
  }
  return undefined
}

const SWITCHES = ["signIn", "cookie"]
const DELIVERIES = ["land", "landNewest", "fail", "landThenSignIn"]

describe("no order of events shows one visitor another visitor's data", () => {
  const saved = new Map<PropertyKey, PropertyDescriptor | undefined>()
  beforeAll(() => {
    for (const key of ["window", "document", CLIENTS, LISTENERS, CHANNEL]) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    }
    // Listeners and channels other test files left open would run on every sign-in of every order,
    // turning a run of milliseconds into minutes. The model has one tab.
    Reflect.deleteProperty(globalThis, LISTENERS)
    Reflect.set(globalThis, CHANNEL, { postMessage: ignore })
    Reflect.set(globalThis, "window", globalThis)
  })
  afterAll(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, key)
      else Object.defineProperty(globalThis, key, descriptor)
    }
  })

  const check = async (create: Create, events: readonly string[]) => {
    expect(await explore(create, [...events, ...SWITCHES, ...DELIVERIES], DEPTH)).toBeUndefined()
  }

  test("query", async () => {
    const events = ["mount", "unmount", "fetch", "invalidate", "write", "read", "gc"]
    await check(queryScenario, events)
  }, 600_000)

  test("infinite query", async () => {
    const events = ["mount", "unmount", "fetch", "nextPage", "previousPage", "invalidate", "gc"]
    await check(infiniteScenario, events)
  }, 600_000)

  test("mutation", async () => {
    await check(mutationScenario, ["mount", "unmount", "mutate"])
  }, 600_000)

  const pinned: ReadonlyArray<readonly [string, Create, string]> = [
    [
      "a handle kept past its eviction, refetched after a sign-in",
      queryScenario,
      "mount unmount write gc signIn fetch",
    ],
    [
      "a third visitor while the reload for an earlier change is still in flight",
      queryScenario,
      "fetch landThenSignIn cookie write cookie",
    ],
    [
      "an evicted paged handle whose next page lands as the visitor changes",
      infiniteScenario,
      "fetch land mount unmount nextPage gc landThenSignIn",
    ],
    [
      "a sign-in while the second reload for a change is in flight",
      queryScenario,
      "mount cookie read cookie read cookie landNewest",
    ],
    ["a settled mutation after a sign-in", mutationScenario, "mutate land signIn"],
    [
      "a mutation whose cookie changed, then used again",
      mutationScenario,
      "mutate cookie mutate land",
    ],
    ["a settled mutation a mounted component shows", mutationScenario, "mount mutate land signIn"],
  ]
  for (const [name, create, order] of pinned) {
    test(name, async () => {
      expect(await leaksIn(create, order.split(" "))).toEqual([])
    })
  }
})
