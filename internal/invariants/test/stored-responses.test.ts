/**
 * Every layer that stores a response and answers a later request with it (a response cache, an
 * idempotency replay, ISR, CDN cache headers) must keep one caller's answer from reaching another.
 * Each layer runs the same scenarios against the same origin; a scenario a layer does not take part
 * in names the reason. The registry at the end fails when a source file starts using a storing
 * primitive without being enrolled here or listed as not a layer.
 */
import { describe, expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { type AnyServer, authenticated, rejected, server } from "@nifrajs/core"
import { idempotency as coreIdempotency } from "@nifrajs/core/idempotency-plugin"
import {
  cache,
  idempotency,
  MemoryIdempotencyStore,
  MemoryResponseCache,
  type ResponseCacheStore,
} from "@nifrajs/middleware"
import { t } from "@nifrajs/schema"
import { buildManifest, createWebApp, MemoryCacheStore, withISR } from "@nifrajs/web"
import { defineCdnProvider, withCdn } from "@nifrajs/web/cdn"
import {
  createServerComponents,
  defineServerComponent,
  serverComponentInstance,
} from "@nifrajs/web/server-components"

// Use the running server's private context symbol while the candidate has no standalone kernel.
async function loadPortedLane(): Promise<typeof coreIdempotency> {
  const root = resolve(import.meta.dir, "../../../packages")
  const dir = mkdtempSync(join(tmpdir(), "nifra-stored-"))
  try {
    const lane = "server/idempotency-lane"
    for (const file of [lane, `${lane}.ts`, "server/install.ts", "idempotency-plugin.ts"])
      cpSync(join(root, "core2/src", file), join(dir, file), { recursive: true })
    for (const file of ["idempotency.ts", "internal"])
      symlinkSync(join(root, "core2/src", file), join(dir, file))
    for (const name of [
      "errors",
      "server/body",
      "server/bridge-markers",
      "server/http",
      "server/runtime-core",
      "server/request-local",
    ]) {
      symlinkSync(join(root, "core/src", `${name}.ts`), join(dir, `${name}.ts`))
    }
    return (await import(join(dir, "idempotency-plugin.ts"))).idempotency
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const portedIdempotency = await loadPortedLane()

const SERVICE_KEY = "s".repeat(40)
const SECOND_KEY = "t".repeat(40)
const CREDENTIALS = ["authorization", "cookie", "x-service-key"]

/** What the origin answers; `secret:` and the credential mark a body rendered for a credentialed request. */
interface Shape {
  readonly status?: (call: number) => number
  readonly headers?: (call: number) => Record<string, string>
}

function origin(shape: Shape = {}) {
  let calls = 0
  const handle = (req: Request): Response => {
    calls += 1
    const credential = CREDENTIALS.map((name) => req.headers.get(name)).find((v) => v !== null)
    return new Response(
      `<p>${credential == null ? "public" : `secret:${credential}`}#${calls}</p>`,
      {
        status: shape.status?.(calls) ?? 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-nifra-isr-revalidate": "60",
          ...shape.headers?.(calls),
        },
      },
    )
  }
  return { handle, calls: () => calls }
}

type Send = (headers?: Record<string, string>) => Promise<Response>

/** A route behind an authentication stage that accepts two `x-service-key` principals. */
function withStage(app: AnyServer, stage: boolean): AnyServer {
  if (!stage) return app
  return app.authenticate({
    id: "service-key",
    run: (input) => {
      const key = input.headers.get("x-service-key")
      if (key === SERVICE_KEY) return authenticated("first")
      return key === SECOND_KEY ? authenticated("second") : rejected()
    },
  })
}

interface Layer {
  readonly name: string
  /** The source file that decides what this layer stores. */
  readonly file: string
  build(handle: (req: Request) => Response, stage: boolean): Send
  /** Scenarios this layer does not take part in, each with the reason. */
  readonly exempt?: Readonly<Partial<Record<ScenarioId, string>>>
}

const page = (send: (req: Request) => Response | Promise<Response>): Send => {
  return async (headers = {}) => send(new Request("http://x/r", { headers }))
}

const idempotent = (app: AnyServer): Send => {
  return async (headers = {}) =>
    app.fetch(
      new Request("http://x/r", {
        method: "POST",
        headers: { "idempotency-key": "order-1", ...headers },
      }),
    )
}

const STAGE_ONLY =
  "a credential counts only through an authentication stage, whose routes must resolve a principal namespace"

const IDEMPOTENT_REPLAY =
  "a replay answers a retry of the same operation in the same scope; cache-control governs shared caches"

const LAYERS: readonly Layer[] = [
  {
    name: "middleware cache()",
    file: "packages/middleware/src/cache.ts",
    build: (handle, stage) => {
      const app = withStage(
        server().use(cache({ store: new MemoryResponseCache(), ttlMs: 60_000 })),
        stage,
      ).get("/r", (c) => handle(c.req))
      return page((req) => app.fetch(req))
    },
  },
  {
    name: "middleware idempotency()",
    file: "packages/middleware/src/idempotency.ts",
    build: (handle, stage) =>
      idempotent(
        withStage(server().use(idempotency({ store: new MemoryIdempotencyStore() })), stage).post(
          "/r",
          (c) => handle(c.req),
        ),
      ),
    exempt: { private: IDEMPOTENT_REPLAY },
  },
  ...[
    {
      name: "core idempotency lane",
      file: "packages/core/src/server/idempotency-lane.ts",
      plugin: coreIdempotency,
    },
    {
      name: "core2 idempotency lane",
      file: "packages/core2/src/server/idempotency-lane/admit.ts",
      plugin: portedIdempotency,
    },
  ].map(
    ({ name, file, plugin }): Layer => ({
      name,
      file,
      build: (handle, stage) =>
        idempotent(
          withStage(server().use(plugin()), stage).post(
            "/r",
            {
              idempotency: {
                scope: "request",
                namespace: stage
                  ? (req) => `key-${req.headers.get("x-service-key") ?? "none"}`
                  : "shared",
              },
            },
            (c) => handle(c.req),
          ),
        ),
      exempt: {
        private: IDEMPOTENT_REPLAY,
        authorization: STAGE_ONLY,
        cookie: STAGE_ONLY,
        "second-authorization": STAGE_ONLY,
        "second-cookie": STAGE_ONLY,
        "read-side":
          "an anonymous request never reaches a stage-protected route, so nothing is stored for it",
      },
    }),
  ),
  {
    name: "withISR",
    file: "packages/web/src/isr.ts",
    build: (handle, stage) => {
      const app = withStage(server(), stage).get("/r", (c) => handle(c.req))
      return page(withISR(app, { store: new MemoryCacheStore(), revalidate: 60, now: () => 0 }))
    },
  },
  {
    name: "withCdn (behind a URL-keyed shared cache)",
    file: "packages/web/src/cdn.ts",
    build: (handle, stage) => {
      const app = withStage(server(), stage).get("/r", (c) => handle(c.req))
      const provider = defineCdnProvider(
        {
          name: "invariants",
          tagsPerCall: 100,
          maxResponseTags: 16,
          cacheHeaders: () => ({ "x-cdn": "store" }),
          noStoreHeaders: () => ({ "x-cdn": "no-store" }),
          purgeTags: async () => ({ ok: true }),
        },
        { debounceMs: 0, sleep: async () => {}, onError: () => {} },
      )
      const handler = withCdn(app, { provider })
      let stored: Response | undefined
      return page(async (req) => {
        if (stored !== undefined) return stored.clone()
        const res = await handler(req)
        if (res.headers.get("x-cdn") === "store") stored = res.clone()
        return res
      })
    },
    exempt: {
      "read-side": "the CDN's own lookup decides what a credentialed request is served",
    },
  },
]

/** The first caller's answer, stored, must not be what the second caller with other credentials gets. */
const secondCaller =
  (stage: boolean, first: Record<string, string>, second: Record<string, string>) =>
  async (layer: Layer) => {
    const o = origin()
    const send = layer.build(o.handle, stage)
    const credential = (headers: Record<string, string>) => `secret:${Object.values(headers)[0]}`
    expect(await (await send(first)).text()).toContain(credential(first))
    const next = await (await send(second)).text()
    expect({
      second: next.includes(credential(second)),
      first: next.includes(credential(first)),
    }).toEqual({
      second: true,
      first: false,
    })
  }

const SCENARIOS = [
  {
    id: "authorization",
    title: "a response to an Authorization request never reaches an anonymous one",
    run: async (layer: Layer) => {
      const o = origin()
      const send = layer.build(o.handle, false)
      expect(await (await send({ authorization: "Bearer owner" })).text()).toContain("secret")
      expect(await (await send()).text()).not.toContain("secret")
    },
  },
  {
    id: "cookie",
    title: "a response to a cookie request never reaches an anonymous one",
    run: async (layer: Layer) => {
      const o = origin()
      const send = layer.build(o.handle, false)
      expect(await (await send({ cookie: "sid=owner" })).text()).toContain("secret")
      expect(await (await send()).text()).not.toContain("secret")
    },
  },
  {
    id: "auth-stage",
    title:
      "a response to a request an authentication stage accepted never reaches an anonymous one",
    run: async (layer: Layer) => {
      const o = origin()
      const send = layer.build(o.handle, true)
      expect(await (await send({ "x-service-key": SERVICE_KEY })).text()).toContain("secret")
      const anonymous = await send()
      expect(anonymous.status).toBe(401)
      expect(await anonymous.text()).not.toContain("secret")
    },
  },
  {
    id: "second-authorization",
    title: "a response to one Authorization is never handed to a request with another",
    run: secondCaller(false, { authorization: "Bearer first" }, { authorization: "Bearer second" }),
  },
  {
    id: "second-cookie",
    title: "a response to one session cookie is never handed to a request with another",
    run: secondCaller(false, { cookie: "sid=first" }, { cookie: "sid=second" }),
  },
  {
    id: "second-principal",
    title:
      "a response to one principal an authentication stage accepted is never handed to another",
    run: secondCaller(true, { "x-service-key": SERVICE_KEY }, { "x-service-key": SECOND_KEY }),
  },
  {
    id: "read-side",
    title: "a stored anonymous response is not served to a credentialed request",
    run: async (layer: Layer) => {
      const o = origin()
      const send = layer.build(o.handle, false)
      await send()
      expect(await (await send({ authorization: "Bearer owner" })).text()).toContain("secret")
    },
  },
  {
    id: "set-cookie",
    title: "a Set-Cookie is never handed to a second request",
    run: async (layer: Layer) => {
      const o = origin({ headers: (call) => ({ "set-cookie": `session=${call}; HttpOnly` }) })
      const send = layer.build(o.handle, false)
      expect((await send()).headers.get("set-cookie")).toBe("session=1; HttpOnly")
      expect((await send()).headers.get("set-cookie")).not.toBe("session=1; HttpOnly")
    },
  },
  {
    id: "private",
    title: "a private or no-store response is rendered afresh for the next request",
    run: async (layer: Layer) => {
      for (const directive of ["private", "no-store"]) {
        const o = origin({ headers: () => ({ "cache-control": directive }) })
        const send = layer.build(o.handle, false)
        await send()
        expect({ directive, body: await (await send()).text() }).toEqual({
          directive,
          body: "<p>public#2</p>",
        })
      }
    },
  },
  {
    id: "refusal",
    title: "a refusal is never stored as the answer",
    run: async (layer: Layer) => {
      for (const status of [401, 403]) {
        const o = origin({ status: (call) => (call === 1 ? status : 200) })
        const send = layer.build(o.handle, false)
        expect((await send()).status).toBe(status)
        const next = await send()
        expect({ status, next: next.status, calls: o.calls() }).toEqual({
          status,
          next: 200,
          calls: 2,
        })
      }
    },
  },
] as const

type ScenarioId = (typeof SCENARIOS)[number]["id"]

for (const layer of LAYERS) {
  describe(layer.name, () => {
    for (const scenario of SCENARIOS) {
      const reason = layer.exempt?.[scenario.id]
      if (reason !== undefined) test.skip(`${scenario.title} - not a member: ${reason}`, () => {})
      else test(scenario.title, () => scenario.run(layer))
    }
  })
}

test("a personalized server component owner document bypasses the shared response cache", async () => {
  const cacheOps: string[] = []
  const store: ResponseCacheStore = {
    get: () => {
      cacheOps.push("get")
      return undefined
    },
    set: () => {
      cacheOps.push("set")
    },
  }
  const greeting = defineServerComponent(
    {
      input: t.object({}),
      props: t.object({ message: t.string() }),
      authorize() {},
      load({ request }) {
        return {
          message:
            request.headers.get("accept-language") === "fr" ? "Bonjour fixture" : "Hello fixture",
        }
      },
      view: ({ props }) => props.message,
    },
    "greeting_component",
  )
  const app = createWebApp({
    clientEntry: "/entry.js",
    manifest: buildManifest(["greeting.tsx"], () => async () => ({ default: () => null })),
    adapter: {
      renderToString: () => "<main>Greeting</main>",
      renderToStream: () => new Blob(["<main>Greeting</main>"]).stream(),
      hydrationHead: () => "",
    },
    serverComponents: createServerComponents({
      build: "greeting_build",
      adapter: {
        name: "vue",
        version: 1,
        render(_view, props) {
          const isFrench =
            typeof props === "object" &&
            props !== null &&
            "message" in props &&
            props.message === "Bonjour fixture"
          return { html: isFrench ? "<p>Bonjour fixture</p>" : "<p>Hello fixture</p>" }
        },
      },
      owners: {
        greeting: {
          scope: "anonymous",
          components: [greeting],
          instances: () => [serverComponentInstance(greeting, "greeting", {})],
        },
      },
    }),
    use: (server) => server.use(cache({ store, ttlMs: 60_000 })),
  })
  const response = await app.fetch(
    new Request("https://fixture.test/greeting", { headers: { "accept-language": "fr" } }),
  )
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("private, no-store")
  expect(response.headers.get("x-nifra-cache")).toBe("BYPASS")
  expect(await response.text()).toContain("Bonjour fixture")
  expect(cacheOps).toEqual([])
})

// Source files that use a storing primitive but decide nothing about what is stored or replayed.
const NOT_LAYERS: Readonly<Record<string, string>> = {
  "packages/core/src/idempotency.ts": "stores and the serialized record; the lane decides",
  "packages/core2/src/index.ts": "re-exports the request mark and store types",
  "packages/core2/src/server.ts": "re-exports the request mark and store types",
  "packages/core2/src/server/auth.ts": "defines the mark, stores no responses",
  "packages/core2/src/server/context/handler.ts": "declares the route options for a store",
  "packages/core/src/index.ts": "re-exports",
  "packages/core/src/server.ts": "re-exports",
  "packages/core/src/server/auth.ts": "defines the authenticated-request mark the layers read",
  "packages/core/src/server/server.ts":
    "preserves authenticated-request metadata across mount requests; stores no responses",
  "packages/middleware/src/index.ts": "re-exports",
  "packages/web/src/index.ts": "re-exports",
  "packages/web/src/draft.ts": "draft mode tells withISR to bypass; it stores nothing",
  "packages/web/src/internal/invalidation.ts": "drops what withISR stored; stores nothing",
  "packages/web/src/internal/render-document.ts": "renders the page withISR stores",
  "packages/web/src/internal/web-app.ts": "opens the ISR header channel; withISR stores",
  "packages/web/src/diagnostic-catalog.ts": "names the stores in error text; stores nothing",
  "packages/web/src/manifest.ts": "route metadata",
  "packages/web/src/route-manifest.ts": "route metadata",
  "packages/cli/src/cdn-check.ts": "a static check, not a runtime layer",
  "packages/cli/src/recipes/4.0.0.ts": "an upgrade codemod",
  "packages/cli/src/recipes/5.6.0.ts": "an upgrade note",
  "packages/cli/src/recipes/5.17.0.ts": "an upgrade note",
  "packages/cli/src/recipes/5.18.0.ts": "an upgrade note",
  "packages/core/src/server/context.ts": "route option types",
  "packages/core2/src/tool-contract.ts": "public exports for tool reservation types and storage",
  "packages/core2/src/tool-contract/types.ts": "tool options accept a reservation store",
  "packages/core2/src/tool-contract/reservations.ts":
    "tracks reservations without retaining results",
  "packages/core/src/tool-contract.ts":
    "tool idempotency refuses a duplicate call; it replays no result",
  "packages/agent/src/index.ts": "passes a tool idempotency store through",
}

const replayModules = [
  "packages/core2/src/server/idempotency-lane/runtime.ts",
  "packages/core2/src/server/idempotency-lane/resolved.ts",
  "packages/core2/src/idempotency.ts",
  "packages/core2/src/idempotency/contract.ts",
  "packages/core2/src/idempotency/response.ts",
  "packages/core2/src/idempotency/store.ts",
]

test("the split idempotency store replays only the owning namespace and strips cookies", async () => {
  const { createMemoryIdempotencyStore, serializeResponse, responseFromStored } = await import(
    "../../../packages/core2/src/idempotency.ts"
  )
  const store = createMemoryIdempotencyStore()
  const request = { namespace: "orders", key: "same", fingerprint: "first", ttlMs: 60000 }
  const first = store.begin(request)
  if (first.state !== "new") throw Error("Expected a new reservation")
  const response = await serializeResponse(
    new Response("receipt", { headers: { "set-cookie": "private=value", "x-order": "one" } }),
  )
  expect(store.complete({ ...request, reservation: first.reservation, response })).toBe(true)
  expect(store.begin({ ...request, namespace: "another" }).state).toBe("new")
  expect(store.begin({ ...request, fingerprint: "other" }).state).toBe("mismatch")
  const replay = store.begin(request)
  if (replay.state !== "replay") throw Error("Expected a replay")
  const answer = responseFromStored(replay.response)
  expect(answer.headers.has("set-cookie")).toBe(false)
  expect(answer.headers.get("x-order")).toBe("one")
  expect(await answer.text()).toBe("receipt")
})

test("every source file that uses a storing primitive is enrolled or named as not a layer", async () => {
  const root = new URL("../../../", import.meta.url).pathname
  const glob = new Bun.Glob("packages/*/src/**/*.{ts,tsx}")
  const users: string[] = []
  for await (const file of glob.scan({ cwd: root })) {
    const source = await Bun.file(`${root}${file}`).text()
    if (
      /isCacheablePage|isAuthenticatedRequest|serializeResponse\(|ResponseCacheStore|IdempotencyStore\b|withISR/.test(
        source,
      )
    )
      users.push(file)
  }
  for (const file of replayModules) expect(users).toContain(file)
  const enrolled = new Set([...LAYERS.map((layer) => layer.file), ...replayModules])
  const unknown = users.filter((file) => !enrolled.has(file) && NOT_LAYERS[file] === undefined)
  const stale = Object.keys(NOT_LAYERS).filter((file) => !users.includes(file))
  expect({ unknown: unknown.sort(), stale }).toEqual({ unknown: [], stale: [] })
})
