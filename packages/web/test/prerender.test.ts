import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createWebApp, defer } from "../src/index.ts"
import type { GetStaticPaths, RouteEntry } from "../src/manifest.ts"
import {
  cloudflarePagesRoutes,
  htmlFileFor,
  type PrerenderApp,
  prerenderRoutes,
} from "../src/prerender.ts"
import { streamOf } from "./streams.ts"

// A fake route manifest entry - the driver only reads `.pattern` and `.load()` (for `.prerender`).
function route(pattern: string, prerender?: boolean): RouteEntry {
  return {
    id: pattern,
    pattern,
    layoutIds: [],
    file: `${pattern}.tsx`,
    load: async () => ({ default: () => null, ...(prerender === undefined ? {} : { prerender }) }),
  }
}

// A fake dynamic route whose module exports `getStaticPaths`.
function dynamicRoute(pattern: string, getStaticPaths: GetStaticPaths): RouteEntry {
  return {
    id: pattern,
    pattern,
    layoutIds: [],
    file: `${pattern}.tsx`,
    load: async () => ({ default: () => null, getStaticPaths }),
  }
}

// A fake app: the document GET returns HTML; the data-mode GET (x-nifra-data header) returns the
// loader data with a content-type (JSON by default; pass NDJSON to exercise the deferred skip).
function fakeApp(
  status = 200,
  body = "<!doctype html><html><body>hi</body></html>",
  dataBody = '{"ok":true}',
  dataContentType = "application/json",
) {
  const urls: string[] = []
  const dataUrls: string[] = []
  const app: PrerenderApp = {
    fetch: async (req) => {
      if (req.headers.get("x-nifra-data") !== null) {
        dataUrls.push(req.url)
        return new Response(dataBody, { status, headers: { "content-type": dataContentType } })
      }
      urls.push(req.url)
      return new Response(body, { status })
    },
  }
  return { app, urls, dataUrls }
}

describe("htmlFileFor", () => {
  test("maps a static pattern to its output file", () => {
    expect(htmlFileFor("/")).toBe("index.html")
    expect(htmlFileFor("/about")).toBe("about/index.html")
    expect(htmlFileFor("/a/b/c")).toBe("a/b/c/index.html")
    expect(htmlFileFor("/about/")).toBe("about/index.html") // trailing slash trimmed
  })

  test("writes each segment decoded, as a static host looks it up", () => {
    expect(htmlFileFor("/caf%C3%A9/a%20b")).toBe("café/a b/index.html")
    // No file name maps back to these, so they stay as written (and prerender skips them).
    expect(htmlFileFor("/x/a%2Fb/%2E%2E/%E0")).toBe("x/a%2Fb/%2E%2E/%E0/index.html")
  })
})

describe("prerenderRoutes", () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nifra-prerender-"))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  test("writes index.html for an opted-in static route + reports it", async () => {
    const { app, urls } = fakeApp(200, "<!doctype html><html><body>HOME</body></html>")
    const result = await prerenderRoutes({ app, routes: [route("/", true)], outDir: dir })

    expect(urls).toEqual(["http://localhost/"]) // synthetic GET at the default origin
    const written = readFileSync(join(dir, "index.html"), "utf8")
    expect(written).toContain("HOME")
    expect(result.prerendered).toEqual([
      {
        path: "/",
        file: "index.html",
        bytes: written.length,
        dataFile: "_data.json",
        serveHeaders: {},
      },
    ])
    expect(result.skipped).toEqual([])
  })

  test("opted-in public JSON pages share a load across artifacts and render paths concurrently", async () => {
    let calls = 0
    let active = 0
    let peak = 0
    const route: RouteEntry = {
      ...dynamicRoute("/product/:id", () => ({
        paths: ["a", "b", "c"].map((id) => ({ params: { id } })),
      })),
      load: async () => ({
        default: () => null,
        prerenderData: "reuse",
        getStaticPaths: () => ({ paths: ["a", "b", "c"].map((id) => ({ params: { id } })) }),
        loader: async ({ params }) => {
          calls++
          peak = Math.max(peak, ++active)
          await Bun.sleep(2)
          active--
          return { id: params.id }
        },
      }),
    }
    const app = createWebApp({
      adapter: { hydrationHead: () => "", renderToStream: () => streamOf("<p>item</p>") },
      manifest: { routes: [route], layouts: {} },
      clientEntry: "/client.js",
    })
    const result = await prerenderRoutes({
      app,
      routes: [route],
      outDir: dir,
      secrets: { env: {} },
    })
    expect(calls).toBe(3)
    // The first path renders alone, to show that its load is reused.
    expect(peak).toBe(2)
    expect(result.prerendered.map(({ path }) => path)).toEqual([
      "/product/a",
      "/product/b",
      "/product/c",
    ])
    expect(JSON.parse(readFileSync(join(dir, "product/b/_data.json"), "utf8"))).toEqual({ id: "b" })
  })

  test("opted-in pages whose load cannot be reused render one at a time", async () => {
    let calls = 0
    let active = 0
    let peak = 0
    const paths = ["a", "b", "c"].map((id) => ({ params: { id } }))
    const page: RouteEntry = {
      ...dynamicRoute("/product/:id", () => ({ paths })),
      load: async () => ({
        default: () => null,
        prerenderData: "reuse",
        getStaticPaths: () => ({ paths }),
        loader: async () => {
          calls++
          peak = Math.max(peak, ++active)
          await new Promise((resolve) => setImmediate(resolve))
          active--
          return { later: defer(Promise.resolve(1)) }
        },
      }),
    }
    const app = createWebApp({
      adapter: { hydrationHead: () => "", renderToStream: () => streamOf("<p>item</p>") },
      manifest: { routes: [page], layouts: {} },
      clientEntry: "/client.js",
    })
    await prerenderRoutes({ app, routes: [page], outDir: dir, secrets: { env: {} } })
    expect(calls).toBe(6)
    expect(peak).toBe(1)
  })

  test("a custom app wrapper can still answer navigation data differently", async () => {
    let calls = 0
    const page: RouteEntry = {
      ...route("/", true),
      load: async () => ({
        default: () => null,
        prerender: true,
        prerenderData: "reuse",
        loader: () => ({ calls: ++calls }),
      }),
    }
    const inner = createWebApp({
      adapter: { hydrationHead: () => "", renderToStream: () => streamOf("<p>home</p>") },
      manifest: { routes: [page], layouts: {} },
      clientEntry: "/client.js",
    })
    const app: PrerenderApp = {
      fetch: (req) =>
        req.headers.has("x-nifra-data") ? Response.json({ navigation: true }) : inner.fetch(req),
    }
    const result = await prerenderRoutes({ app, routes: [page], outDir: dir, secrets: { env: {} } })
    expect(result.prerendered[0]?.dataFile).toBe("_data.json")
    expect(JSON.parse(readFileSync(join(dir, "_data.json"), "utf8"))).toEqual({ navigation: true })
  })

  test("an opted-in companion still goes through the data GET's request hooks", async () => {
    const page: RouteEntry = {
      ...route("/", true),
      load: async () => ({
        default: () => null,
        prerender: true,
        prerenderData: "reuse",
        loader: () => ({ value: "home" }),
      }),
    }
    const app = createWebApp({
      adapter: { hydrationHead: () => "", renderToStream: () => streamOf("<p>home</p>") },
      manifest: { routes: [page], layouts: {} },
      clientEntry: "/client.js",
    })
    app.onRequest((req) =>
      req.headers.has("x-nifra-data") ? new Response(null, { status: 403 }) : undefined,
    )
    const result = await prerenderRoutes({ app, routes: [page], outDir: dir, secrets: { env: {} } })
    expect(result.prerendered[0]?.dataFile).toBeUndefined()
    expect(existsSync(join(dir, "_data.json"))).toBe(false)
  })

  test("writes the prerendered list a page hands over as a URL", async () => {
    const listUrl = "/__nifra/prerendered.json?v=0a1b2c3d"
    const requested: string[] = []
    const app: PrerenderApp = {
      fetch: async (req) => {
        requested.push(new URL(req.url).pathname + new URL(req.url).search)
        if (req.url.endsWith(listUrl)) return Response.json(["/"])
        return new Response(`<script>({"__NIFRA_PRERENDERED__":"${listUrl}"})</script>`)
      },
    }
    const result = await prerenderRoutes({ app, routes: [route("/", true)], outDir: dir })
    expect(readFileSync(join(dir, "__nifra/prerendered.json"), "utf8")).toBe('["/"]')
    expect(requested.filter((url) => url === listUrl)).toHaveLength(1)
    expect(result.skipped).toEqual([])
  })

  test("a prerendered list the app fails to serve is reported, not written", async () => {
    const listUrl = "/__nifra/prerendered.json?v=0a1b2c3d"
    const app: PrerenderApp = {
      fetch: async (req) =>
        req.url.endsWith(listUrl)
          ? new Response("down", { status: 503 })
          : new Response(`<script>({"__NIFRA_PRERENDERED__":"${listUrl}"})</script>`),
    }
    const result = await prerenderRoutes({ app, routes: [route("/", true)], outDir: dir })
    expect(existsSync(join(dir, "__nifra/prerendered.json"))).toBe(false)
    expect(result.skipped).toEqual([
      { path: "/__nifra/prerendered.json", reason: "list returned HTTP 503" },
    ])
  })

  test("emits a static _data.json next to index.html (JSON data-mode) for soft-nav", async () => {
    const { app, dataUrls } = fakeApp(200, "<html>x</html>", '{"user":{"id":"7"}}')
    const result = await prerenderRoutes({
      app,
      routes: [route("/users-static", true)],
      outDir: dir,
    })
    expect(dataUrls).toEqual(["http://localhost/users-static"]) // a data-mode GET was issued
    expect(readFileSync(join(dir, "users-static/_data.json"), "utf8")).toBe('{"user":{"id":"7"}}')
    expect(result.prerendered[0]?.dataFile).toBe("users-static/_data.json")
  })

  test("skips _data.json when the data-mode response is NDJSON (deferred loader)", async () => {
    const { app } = fakeApp(200, "<html>x</html>", '{"feed":0}\n', "application/x-ndjson")
    const result = await prerenderRoutes({ app, routes: [route("/feed", true)], outDir: dir })
    expect(existsSync(join(dir, "feed/index.html"))).toBe(true) // HTML still written
    expect(existsSync(join(dir, "feed/_data.json"))).toBe(false) // but no static data
    expect(result.prerendered[0]?.dataFile).toBeUndefined()
  })

  test("writes nested <path>/index.html for a nested static route", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({ app, routes: [route("/docs/intro", true)], outDir: dir })
    expect(existsSync(join(dir, "docs/intro/index.html"))).toBe(true)
    expect(result.prerendered[0]?.file).toBe("docs/intro/index.html")
  })

  test("skips a dynamic (param) route - deferred to getStaticPaths", async () => {
    const { app, urls } = fakeApp()
    const result = await prerenderRoutes({ app, routes: [route("/users/:id", true)], outDir: dir })
    expect(urls).toEqual([]) // never fetched
    expect(result.prerendered).toEqual([])
    expect(result.skipped[0]).toMatchObject({
      path: "/users/:id",
      reason: expect.stringContaining("getStaticPaths"),
    })
  })

  // The recorded path is what the prerendered-page lookup compares to a request's raw path, so it must
  // be the spelling a browser sends for the same link; the file name is the decoded text.
  test("a param holding sub-delimiters is recorded and written in the shared spelling", async () => {
    const { app, urls } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [
        dynamicRoute("/p/:slug", async () => ({
          paths: [
            { params: { slug: "a+b,c;d=e@f[g]" } },
            { params: { slug: ".." } },
            { params: { slug: "" } },
          ],
        })),
      ],
      outDir: dir,
    })
    expect(result.prerendered.map((p) => p.path)).toEqual(["/p/a+b,c%3Bd=e@f%5Bg%5D"])
    expect(urls).toEqual(["http://localhost/p/a+b,c%3Bd=e@f%5Bg%5D"])
    expect(existsSync(join(dir, "p", "a+b,c;d=e@f[g]", "index.html"))).toBe(true)
    expect(result.skipped.map((s) => s.reason)).toEqual([
      expect.stringContaining("no path can carry: slug"),
      expect.stringContaining("missing param(s): slug"),
    ])
  })

  test("skips a wildcard route", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [route("/files/*path", true)],
      outDir: dir,
    })
    expect(result.prerendered).toEqual([])
    expect(result.skipped).toHaveLength(1)
  })

  test("skips a static route that didn't opt in", async () => {
    const { app, urls } = fakeApp()
    const result = await prerenderRoutes({ app, routes: [route("/about")], outDir: dir }) // no prerender flag
    expect(urls).toEqual([])
    expect(result.skipped[0]).toMatchObject({
      path: "/about",
      reason: expect.stringContaining("opted in"),
    })
  })

  test("skips (not throws) when the app renders a non-OK response", async () => {
    const { app } = fakeApp(500)
    const result = await prerenderRoutes({ app, routes: [route("/boom", true)], outDir: dir })
    expect(existsSync(join(dir, "boom/index.html"))).toBe(false)
    expect(result.prerendered).toEqual([])
    expect(result.skipped[0]).toMatchObject({
      path: "/boom",
      reason: expect.stringContaining("500"),
    })
  })

  test("honors a custom origin in the synthetic request", async () => {
    const { app, urls } = fakeApp()
    await prerenderRoutes({
      app,
      routes: [route("/", true)],
      outDir: dir,
      origin: "https://example.com",
    })
    expect(urls).toEqual(["https://example.com/"])
  })

  test("prerenders the opted-in subset and reports the rest, in one pass", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [
        route("/", true),
        route("/about", true),
        route("/users/:id", true),
        route("/private"),
      ],
      outDir: dir,
    })
    expect(result.prerendered.map((p) => p.path).sort()).toEqual(["/", "/about"])
    expect(result.skipped.map((s) => s.path).sort()).toEqual(["/private", "/users/:id"])
    expect(existsSync(join(dir, "index.html"))).toBe(true)
    expect(existsSync(join(dir, "about/index.html"))).toBe(true)
  })

  test("dynamic route: getStaticPaths enumerates concrete paths → one index.html each", async () => {
    const { app, urls } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [
        dynamicRoute("/users/:id", async () => ({
          paths: [{ params: { id: "1" } }, { params: { id: "2" } }],
        })),
      ],
      outDir: dir,
    })
    expect(urls.sort()).toEqual(["http://localhost/users/1", "http://localhost/users/2"])
    expect(existsSync(join(dir, "users/1/index.html"))).toBe(true)
    expect(existsSync(join(dir, "users/2/index.html"))).toBe(true)
    expect(result.prerendered.map((p) => p.path).sort()).toEqual(["/users/1", "/users/2"])
    expect(result.fallbacks).toEqual({ "/users/:id": "ssr" }) // default fallback
  })

  test("dynamic route: a multi-param pattern fills every segment", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [
        dynamicRoute("/blog/:year/:slug", async () => ({
          paths: [{ params: { year: "2026", slug: "hello" } }],
        })),
      ],
      outDir: dir,
    })
    expect(existsSync(join(dir, "blog/2026/hello/index.html"))).toBe(true)
    expect(result.prerendered[0]?.path).toBe("/blog/2026/hello")
  })

  test("a dynamic route param is written under the name a static host decodes the URL to", async () => {
    const { app, urls } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [
        dynamicRoute("/blog/:slug", async () => ({
          paths: [{ params: { slug: "café au lait" } }],
        })),
      ],
      outDir: dir,
    })
    expect(urls).toEqual(["http://localhost/blog/caf%C3%A9%20au%20lait"])
    expect(result.prerendered).toEqual([
      {
        path: "/blog/caf%C3%A9%20au%20lait",
        file: "blog/café au lait/index.html",
        bytes: expect.any(Number),
        dataFile: "blog/café au lait/_data.json",
        serveHeaders: {},
      },
    ])
    expect(existsSync(join(dir, "blog/café au lait/index.html"))).toBe(true)
    expect(existsSync(join(dir, "blog/café au lait/_data.json"))).toBe(true)
  })

  test("a param that decodes to a separator or a dot segment is skipped, never written", async () => {
    const { app, urls } = fakeApp()
    const outDir = join(dir, "out")
    const result = await prerenderRoutes({
      app,
      routes: [
        dynamicRoute("/blog/:slug", async () => ({
          paths: [
            { params: { slug: "../../escape hatch" } },
            { params: { slug: ".." } },
            { params: { slug: "a\\b" } },
          ],
        })),
      ],
      outDir,
    })
    expect(urls).toEqual([])
    expect(result.prerendered).toEqual([])
    // `..` has no spelling a URL parser leaves alone, so it is refused when the path is filled and the
    // entry names the route; the others are rendered paths whose file name is unsafe.
    expect(result.skipped.map((s) => s.path)).toEqual([
      "/blog/..%2F..%2Fescape%20hatch",
      "/blog/:slug",
      "/blog/a%5Cb",
    ])
    expect(result.skipped[1]?.reason).toContain("no path can carry: slug")
    expect(existsSync(join(dir, "escape hatch/index.html"))).toBe(false)
    expect(existsSync(outDir)).toBe(false)
  })

  test("unsafe output paths are skipped even if a hand-built manifest supplies one", async () => {
    const { app } = fakeApp()
    const outDir = join(dir, "out")
    const result = await prerenderRoutes({
      app,
      routes: [route("/../escape", true)],
      outDir,
    })
    expect(result.prerendered).toEqual([])
    expect(result.skipped[0]).toEqual({ path: "/../escape", reason: "unsafe output path" })
    expect(existsSync(join(dir, "escape/index.html"))).toBe(false)
  })

  test("dynamic route: a path missing a param is skipped, not written with a literal :name", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [dynamicRoute("/users/:id", async () => ({ paths: [{ params: {} }] }))], // no `id`
      outDir: dir,
    })
    expect(result.prerendered).toEqual([])
    expect(result.skipped[0]).toMatchObject({
      path: "/users/:id",
      reason: expect.stringContaining("missing param"),
    })
  })

  test("dynamic route: fallback '404' is recorded for the deploy layer", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [
        dynamicRoute("/p/:id", async () => ({ paths: [{ params: { id: "x" } }], fallback: "404" })),
      ],
      outDir: dir,
    })
    expect(result.fallbacks).toEqual({ "/p/:id": "404" })
    expect(result.prerendered[0]?.file).toBe("p/x/index.html")
  })
})

describe("prerenderRoutes include", () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nifra-prerender-include-"))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  test("a named static route is prerendered without exporting prerender, the others are not", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [route("/"), route("/about"), route("/pricing", true)],
      outDir: dir,
      include: ["/"],
    })
    expect(result.prerendered.map((p) => p.path).sort()).toEqual(["/", "/pricing"])
    expect(existsSync(join(dir, "index.html"))).toBe(true)
    expect(existsSync(join(dir, "about/index.html"))).toBe(false)
    expect(result.skipped.map((s) => s.path)).toEqual(["/about"])
  })

  test("a path is read as a route pattern whatever its slashes", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({
      app,
      routes: [route("/about"), route("/team/people")],
      outDir: dir,
      include: ["about/", "/team/people/"],
    })
    expect(result.prerendered.map((p) => p.path).sort()).toEqual(["/about", "/team/people"])
  })

  test("a path that is no static route throws, so a typo cannot ship a site without its page", async () => {
    const { app } = fakeApp()
    const run = (include: string[]) =>
      prerenderRoutes({
        app,
        routes: [route("/"), dynamicRoute("/posts/:id", async () => ({ paths: [] }))],
        outDir: dir,
        include,
      })
    await expect(run(["/abuot"])).rejects.toThrow("no static page route at /abuot")
    await expect(run(["/posts/:id"])).rejects.toThrow("no static page route at /posts/:id")
    await expect(run(["/", "/nope", "/also-nope"])).rejects.toThrow("/nope, /also-nope")
    // Refused before the first page is rendered, so nothing is left in the output directory.
    expect(existsSync(join(dir, "index.html"))).toBe(false)
  })

  test("without include a route that does not opt in is still skipped", async () => {
    const { app } = fakeApp()
    const result = await prerenderRoutes({ app, routes: [route("/")], outDir: dir })
    expect(result.prerendered).toEqual([])
    expect(result.skipped).toHaveLength(1)
  })
})

describe("cloudflarePagesRoutes", () => {
  test("excludes assets + each prerendered doc and its _data.json from the worker", () => {
    const routes = cloudflarePagesRoutes({ prerendered: ["/", "/users/7"] })
    expect(routes).toEqual({
      version: 1,
      include: ["/*"],
      exclude: ["/assets/*", "/", "/_data.json", "/users/7", "/users/7/_data.json"],
    })
  })

  test("honors custom staticGlobs", () => {
    const routes = cloudflarePagesRoutes({ prerendered: ["/about"], staticGlobs: ["/static/*"] })
    expect(routes.exclude).toEqual(["/static/*", "/about", "/about/_data.json"])
  })
})
