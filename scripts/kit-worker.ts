import { basename } from "node:path"
import { z } from "zod"
import { kitEntries } from "./kit-entry.ts"

const [kind, dir] = process.argv.slice(2)
if (!dir || (kind !== "core" && kind !== "edge"))
  throw new Error("Expected a package directory and a lane")
const entry = kitEntries(dir)

type App = { fetch(request: Request): Response | Promise<Response> }
const seen = new Set<string>()
async function capture(id: string, result: Response | Promise<Response>) {
  const response = await result
  if (seen.has(id)) throw new Error(`Duplicate scenario: ${id}`)
  seen.add(id)
  const headers = [...response.headers].filter(([name]) => name !== "set-cookie")
  const cookies = response.headers.getSetCookie()
  const bytes = Buffer.from(await response.arrayBuffer()).toString("hex")
  console.log(JSON.stringify({ id, status: response.status, headers, cookies, bytes }))
}

const origin = "https://app.test"
const request = (path: string, init?: RequestInit) => new Request(origin + path, init)
// The framework schema barrel imports core. Use an independent Standard Schema in both processes.
const input = z.strictObject({ name: z.string().min(1) })
const silent = { debug() {}, info() {}, warn() {}, error() {} }
type Policy = "reject" | "strip" | "ignore"

async function common(make: (policy: Policy) => App, miss: App) {
  const app = make("reject")
  for (const path of [
    "/p",
    "/p/42",
    "/p/no",
    "/wild/a/b",
    "/wild/%ZZ",
    "/missing",
    "/throw",
    "/json",
  ]) {
    for (const method of ["GET", "HEAD", "POST"]) {
      await capture(
        `${method} ${path}`,
        app.fetch(request(path, { method, headers: { "content-type": "application/json" } })),
      )
    }
  }
  for (const path of ["/other", "/other?a=2"])
    await capture(`custom ${path}`, miss.fetch(request(path)))
  for (const policy of ["reject", "strip", "ignore"] as const) {
    const target = make(policy)
    for (const [label, body] of Object.entries({
      ok: '{"name":"Ada"}',
      invalid: '{"name":""}',
      malformed: "{",
      poison: '{"name":"x","__proto__":{"x":1}}',
      large: "x".repeat(97),
    })) {
      for (const streamed of [false, true]) {
        const init: RequestInit & { duplex: "half" } = {
          method: "POST",
          headers: { "content-type": "application/json" },
          duplex: "half",
          body: streamed
            ? new ReadableStream({
                start(controller) {
                  for (const part of [body.slice(0, 3), body.slice(3)])
                    controller.enqueue(new TextEncoder().encode(part))
                  controller.close()
                },
              })
            : body,
        }
        await capture(
          `json ${policy} ${label} ${streamed ? "stream" : "text"}`,
          target.fetch(request("/body", init)),
        )
      }
    }
  }
  for (const type of [
    "application/x-www-form-urlencoded",
    "application/octet-stream",
    "text/plain",
  ]) {
    for (const site of [origin, "https://allowed.test", "https://other.test"]) {
      await capture(
        `form ${type} ${site}`,
        app.fetch(
          request("/body", {
            method: "POST",
            headers: { "content-type": type, origin: site },
            body: "name=Ada",
          }),
        ),
      )
    }
  }
}

const options = (protoPoisoning: Policy) => ({
  maxBodyBytes: 96,
  formOrigins: ["https://allowed.test"],
  protoPoisoning,
})
function fail(): never {
  throw new Error("fixture")
}
const json = () => ({ time: new Date(0), count: 42n })
const fallback = () => new Response("custom", { status: 410 })

function routes(
  app: App & {
    get(path: string, handler: (c: { params: unknown }) => unknown): unknown
    post(
      path: string,
      options: { body: typeof input },
      handler: (c: { body: unknown }) => unknown,
    ): unknown
  },
) {
  app.get("/p/:id{[0-9]+}?", (c) => c.params)
  app.get("/wild/*rest", (c) => c.params)
  app.get("/throw", fail)
  app.get("/json", json)
  app.post("/body", { body: input }, (c) => c.body)
  return app
}

async function edge() {
  const { server, notFound }: typeof import("../packages/edge/src/index.ts") = await import(
    entry(".")
  )
  await common(
    (policy) => routes(server(options(policy))),
    server({ notFound: notFound(fallback) }),
  )
}

async function core() {
  const { server }: typeof import("@nifrajs/core/server") = await import(entry("./server"))
  const { notFound }: typeof import("@nifrajs/core/not-found") = await import(entry("./not-found"))
  const { websocket }: typeof import("@nifrajs/core/ws") = await import(entry("./ws"))
  const { streaming }: typeof import("@nifrajs/core/sse") = await import(entry("./sse"))
  const { idempotency }: typeof import("@nifrajs/core/idempotency-plugin") = await import(
    entry("./idempotency-plugin")
  )
  const { useCapability }: typeof import("@nifrajs/core/capabilities") = await import(
    entry("./capabilities")
  )
  await common(
    (policy) => routes(server({ ...options(policy), logger: silent })),
    server().use(notFound(fallback)),
  )
  const paths = server()
    .get("/", (c) => ({ route: "root", search: c.query.toString() }))
    .get("/users/:id", (c) => ({ route: c.params.id, search: c.query.toString() }))
  for (const path of ["", "/", "/?next=/", "/#?q=1", "/?x=1#frag", "/users/7/", "/users/7?x=/"]) {
    await capture(`path ${path}`, paths.fetch(request(path)))
  }
  let runs = 0
  const app = server<{ label: string }>({ logger: silent })
    .get("/platform", (c) => ({ label: c.env.label }))
    .get("/cookies", (c) => {
      c.set.cookie("a", "one")
      c.set.cookie("b", "two")
      return "ok"
    })
    .group("/group", (group) => group.get("/one", () => "group"))
    .merge(server().get("/merge", () => "merge"))
    .mount({ path: "/mount", stripPrefix: true, app: server().get("/item", () => "mount") })
    .use(streaming())
    .sse("/feed", { sse: z.string() }, (_, stream) => {
      stream.send("hello", { event: "message", id: "one" })
      stream.close()
    })
    .use(idempotency())
    .post(
      "/once",
      {
        capabilities: ["items.write"],
        idempotency: { scope: "request", namespace: "public:items" },
      },
      (c) => {
        useCapability(c, "items.write")
        return { runs: ++runs }
      },
    )
  for (const path of ["/platform", "/cookies", "/group/one", "/merge", "/mount/item", "/feed"]) {
    await capture(path, app.fetch(request(path), { env: { label: "test" } }))
  }
  for (const label of ["first", "replay", "conflict"]) {
    await capture(
      label,
      app.fetch(
        request("/once", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "sample" },
          body: label === "conflict" ? '{"x":1}' : "{}",
        }),
      ),
    )
  }
  const order: string[] = []
  const hooks = server()
    .onRequest(() => {
      order.push("request")
    })
    .derive(() => {
      order.push("derive")
      return {}
    })
    .beforeHandle(() => {
      order.push("before")
    })
    .afterHandle(() => {
      order.push("after")
    })
    .get("/hooks", () => {
      order.push("handler")
      return "ok"
    })
  await capture("hooks", hooks.fetch(request("/hooks")))
  await capture("order", Response.json(order))
  for (const withAfter of [false, true]) {
    const pipeline = server({ logger: silent })
      .derive(() => ({ answer: "handled" }))
      .beforeHandle((c) => {
        if (c.query.has("sync")) return false
        if (c.query.has("async")) return Promise.resolve(0)
        return undefined
      })
    const configured = withAfter ? pipeline.afterHandle(() => "changed") : pipeline
    const route = configured.get("/early", (c) => c.answer)
    for (const mode of ["sync", "async", "continue"]) {
      await capture(`early ${withAfter} ${mode}`, route.fetch(request(`/early?${mode}`)))
    }
  }
  for (const stage of ["derive", "before", "handler", "after"]) {
    function settle<T>(at: string, id: string, value: T) {
      if (stage !== at) return value
      return id === "reject" ? Promise.reject(new Error(at)) : Promise.resolve(value)
    }
    const concurrent = server({ logger: silent })
      .derive((c) => {
        const id = c.query.get("id") ?? ""
        c.set.headers["x-request-id"] = id
        return settle("derive", id, { id })
      })
      .beforeHandle((c) => settle("before", c.id, undefined))
      .afterHandle((value, c) => settle("after", c.id, value))
      .get("/overlap", (c) => settle("handler", c.id, c.id))
    const ids = ["first", "reject", "last"]
    const responses = await Promise.all(
      ids.map((id) => concurrent.fetch(request(`/overlap?id=${id}`))),
    )
    for (const [i, response] of responses.entries()) {
      await capture(`overlap ${stage} ${ids[i]}`, response)
    }
  }
  const live = server()
    .use(websocket())
    .ws("/echo", {
      message(ws, data) {
        if (typeof data === "string") ws.send(data)
      },
    })
    .listen(0, { hostname: "127.0.0.1" })
  try {
    const socket = new WebSocket(`ws://127.0.0.1:${live.port}/echo`)
    try {
      const echo = await new Promise<string>((done, reject) => {
        socket.onopen = () => socket.send("ping")
        socket.onmessage = (e) =>
          typeof e.data === "string" ? done(e.data) : reject(new Error("Unexpected frame"))
        socket.onerror = () => reject(new Error("WebSocket failed"))
        socket.onclose = () => reject(new Error("Closed before echo"))
      })
      await capture("ws", new Response(echo))
    } finally {
      socket.close()
    }
  } finally {
    live.stop(true)
  }
}

if (kind === "core") await core()
else await edge()

// A dependency pulling in the original implementation would share its Symbol.for hooks.
if (
  basename(dir) === "core2" &&
  Object.keys(require.cache).some((path) => /[\\/]packages[\\/]core[\\/]/.test(path))
) {
  throw new Error("Candidate process loaded the original core")
}
