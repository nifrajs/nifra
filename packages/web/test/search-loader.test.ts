import { expect, test } from "bun:test"
import type { StandardSchemaV1 } from "@nifrajs/core/server"
import {
  createWebApp,
  type Manifest,
  memoizeSearchSchema,
  type RenderAdapter,
} from "../src/index.ts"
import { searchOfRequest } from "../src/internal/request-search.ts"
import type { LoaderContext } from "../src/manifest.ts"

// Renders the loader data between markers so a test can read ctx.search back out of the HTML.
const stub: RenderAdapter = {
  renderToStream: (_chain, props) => {
    const bytes = new TextEncoder().encode(`[[${JSON.stringify(props.data)}]]`)
    return new ReadableStream({
      start(c) {
        c.enqueue(bytes)
        c.close()
      },
    })
  },
  hydrationHead: () => "",
}

// A hand-rolled Standard Schema: `page` coerced to a finite number (default 1), `q` kept as a string
// (default ""). Anything else falls back - the fail-closed behavior a real valibot/zod schema gives.
const searchSchema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(input: unknown) {
      const raw = input as { page?: unknown; q?: unknown }
      const page = typeof raw.page === "number" && Number.isFinite(raw.page) ? raw.page : 1
      const q = typeof raw.q === "string" ? raw.q : ""
      return { value: { page, q } }
    },
  },
} as const

// A stub that renders RenderProps.search between markers, so a test can assert the SERVER threads the
// validated search into the adapter's render input (RenderProps), not just into the loader's ctx.
const searchStub: RenderAdapter = {
  renderToStream: (_chain, props) => {
    const bytes = new TextEncoder().encode(`<<${JSON.stringify(props.search ?? null)}>>`)
    return new ReadableStream({
      start(c) {
        c.enqueue(bytes)
        c.close()
      },
    })
  },
  hydrationHead: () => "",
}

const appWith = (
  loader: (ctx: LoaderContext) => unknown,
  searchSchemaExport?: unknown,
  adapter: RenderAdapter = stub,
) =>
  createWebApp({
    adapter,
    clientEntry: "/c.js",
    manifest: {
      routes: [
        {
          id: "reports",
          pattern: "/reports",
          layoutIds: [],
          file: "reports.tsx",
          load: async () => ({ default: "reports", loader, searchSchema: searchSchemaExport }),
        },
      ],
      layouts: {},
      notFound: { file: "_404.tsx", load: async () => ({ default: "404" }) },
    } as Manifest,
  })

const bodyOf = (app: { fetch(r: Request): Response | Promise<Response> }, url: string) =>
  Promise.resolve(app.fetch(new Request(`http://x${url}`))).then((r) => r.text())

test("a route searchSchema gives the loader validated, typed ctx.search", async () => {
  const app = appWith((ctx) => ctx.search, searchSchema)
  expect(await bodyOf(app, "/reports?page=2&q=hi")).toContain('[[{"page":2,"q":"hi"}]]')
})

test("invalid search fails closed to the schema defaults, not a 500", async () => {
  const app = appWith((ctx) => ctx.search, searchSchema)
  const res = await app.fetch(new Request("http://x/reports?page=notanumber"))
  expect(res.status).toBe(200)
  expect(await res.text()).toContain('[[{"page":1,"q":""}]]')
})

test("without a searchSchema, ctx.search is the raw parsed query", async () => {
  const app = appWith((ctx) => ctx.search)
  expect(await bodyOf(app, "/reports?page=2&q=hi&flag=true")).toContain(
    '[[{"page":2,"q":"hi","flag":true}]]',
  )
})

test("the render's RenderProps.search is the same validated value as the loader's ctx.search", async () => {
  // Proves the server wiring end to end: the page render threads `search` into the adapter's props, so
  // an adapter's `useSearch` is SSR-correct. The client mount recomputes the identical value via the
  // shared `searchOf`, which is what makes hydration match.
  const app = appWith(() => null, searchSchema, searchStub)
  expect(await bodyOf(app, "/reports?page=3&q=hi")).toContain('<<{"page":3,"q":"hi"}>>')
})

test("RenderProps.search fails closed to the schema defaults on hostile input", async () => {
  const app = appWith(() => null, searchSchema, searchStub)
  expect(await bodyOf(app, "/reports?page=notanumber")).toContain('<<{"page":1,"q":""}>>')
})

// A layout that owns a shared key (`org`); the route's effective search merges it with the page's keys.
const layoutSchema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(input: unknown) {
      const raw = input as { org?: unknown }
      return { value: { org: typeof raw.org === "string" ? raw.org : "none" } }
    },
  },
} as const

test("a layout's searchSchema merges with the page's (page-wins) in ctx.search", async () => {
  const app = createWebApp({
    adapter: stub,
    clientEntry: "/c.js",
    manifest: {
      routes: [
        {
          id: "reports",
          pattern: "/reports",
          layoutIds: ["app"],
          file: "reports.tsx",
          load: async () => ({
            default: "reports",
            loader: (ctx: LoaderContext) => ctx.search,
            searchSchema,
          }),
        },
      ],
      layouts: {
        app: {
          file: "_layout.tsx",
          load: async () => ({ default: "L", searchSchema: layoutSchema }),
        },
      },
      notFound: { file: "_404.tsx", load: async () => ({ default: "404" }) },
    } as Manifest,
  })
  // `org` (layout) + `page`/`q` (page), each validated, merged into one object the loader receives.
  expect(await bodyOf(app, "/reports?org=acme&page=2&q=hi")).toContain(
    '[[{"org":"acme","page":2,"q":"hi"}]]',
  )
})

// The query codec builds one URLSearchParams per parse, so counting them counts a request's parses.
const parsesOf = async (run: () => unknown): Promise<number> => {
  const Real = globalThis.URLSearchParams
  let parses = 0
  class Counted extends Real {
    constructor(...args: ConstructorParameters<typeof Real>) {
      super(...args)
      parses += 1
    }
  }
  Object.defineProperty(globalThis, "URLSearchParams", {
    value: Counted,
    configurable: true,
    writable: true,
  })
  try {
    await run()
  } finally {
    Object.defineProperty(globalThis, "URLSearchParams", {
      value: Real,
      configurable: true,
      writable: true,
    })
  }
  return parses
}

// Hands its input back as the output, the way a hand-rolled schema may.
const passthrough = {
  "~standard": { version: 1, vendor: "test", validate: (input: unknown) => ({ value: input }) },
} as const

test("a request parses its query once, however many places read the search", async () => {
  const withSchema = appWith(() => null, searchSchema, searchStub)
  expect(await parsesOf(() => bodyOf(withSchema, "/reports?page=3&q=hi"))).toBe(1)
  const withoutSchema = appWith(() => null, undefined, searchStub)
  expect(await parsesOf(() => bodyOf(withoutSchema, "/reports?page=3&q=hi"))).toBe(1)
})

test("a loader that edits its ctx.search leaves the render's search alone", async () => {
  const edit = (ctx: LoaderContext) => {
    ctx.search.page = 99
    const tags = ctx.search.tags
    if (Array.isArray(tags)) tags.sort()
    return null
  }
  for (const schema of [undefined, searchSchema, passthrough]) {
    const body = await bodyOf(appWith(edit, schema, searchStub), "/reports?page=3&tags=b&tags=a")
    expect(body).toContain('"page":3')
    if (schema !== searchSchema) expect(body).toContain('"tags":["b","a"]')
  }
})

test("searchOfRequest parses a request's query once, again when its text changed, and refuses a non-object output", async () => {
  const request = new Request("http://x/reports")
  const twice = () => {
    searchOfRequest(request, [searchSchema], "?page=2")
    return searchOfRequest(request, [undefined, searchSchema], "?page=2")
  }
  expect(await parsesOf(twice)).toBe(1)
  expect(twice()).toEqual({ page: 2, q: "" })
  expect(await parsesOf(() => searchOfRequest(request, [undefined], "?q=a"))).toBe(1)
  expect(searchOfRequest(request, [undefined], "?q=a")).toEqual({ q: "a" })
  expect(searchOfRequest(new Request("http://x/"), [undefined], "")).toEqual({})
  const array: StandardSchemaV1 = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: [] }) },
  }
  expect(() => searchOfRequest(new Request("http://x/"), [array], "?q=a")).toThrow(
    "a search schema must produce an object",
  )
})

test("a deterministic search schema validates once per request and detaches nested results", async () => {
  let validations = 0
  const schema = memoizeSearchSchema({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (input: unknown) => {
        validations++
        return { value: input }
      },
    },
  } as const)
  const app = appWith(
    (ctx) => {
      if (Array.isArray(ctx.search.tags)) ctx.search.tags.reverse()
      return null
    },
    schema,
    searchStub,
  )

  const path = "/reports?tags=first&tags=second"
  expect(await bodyOf(app, path)).toContain('"tags":["first","second"]')
  expect(validations).toBe(1)
  expect(await bodyOf(app, path)).toContain('"tags":["first","second"]')
  expect(validations).toBe(2)
  await bodyOf(app, "/reports")
  expect(validations).toBe(3)
})

test("a prior custom validator can still change what the following validator sees", () => {
  let validations = 0
  const schema = memoizeSearchSchema({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (input: unknown) => {
        validations++
        return { value: input }
      },
    },
  } as const)
  const edit = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate(input: unknown) {
        if (typeof input === "object" && input !== null) Object.assign(input, { page: 99 })
        return { value: {} }
      },
    },
  } as const
  const request = new Request("http://x/reports?page=2")
  const raw = "?page=2"
  expect(searchOfRequest(request, [schema], raw)).toEqual({ page: 2 })
  expect(searchOfRequest(request, [edit, schema], raw)).toEqual({ page: 99 })
  expect(searchOfRequest(request, [schema], raw)).toEqual({ page: 2 })
  expect(validations).toBe(2)
})

const echo = (value?: () => Record<string, unknown>) =>
  ({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (input: unknown) => ({ value: value?.() ?? input }),
    },
  }) as const

test("no reader of a memoized schema shares nested data, however large the result", () => {
  const shared = { ids: Array.from({ length: 2_000 }, (_, id) => id) }
  const schema = memoizeSearchSchema(echo(() => shared))
  const request = new Request("http://x/reports?page=1")
  const first = searchOfRequest(request, [schema], "?page=1")
  const second = searchOfRequest(request, [schema], "?page=1")
  expect(first.ids).not.toBe(shared.ids)
  expect(second.ids).not.toBe(shared.ids)
  expect(second.ids).not.toBe(first.ids)
  expect(second).toEqual(shared)
})

test("a chain with an unwrapped schema validates the same way for every reader", () => {
  const marked = memoizeSearchSchema(echo())
  const sort = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate(input: unknown) {
        if (typeof input === "object" && input !== null && "tag" in input) {
          if (Array.isArray(input.tag)) input.tag.reverse()
        }
        return { value: {} }
      },
    },
  } as const
  const raw = "?tag=a&tag=b"
  const request = new Request("http://x/reports" + raw)
  const first = searchOfRequest(request, [marked, sort], raw)
  expect(searchOfRequest(request, [marked, sort], raw)).toEqual(first)
})
