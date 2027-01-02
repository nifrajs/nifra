import { expect, test } from "bun:test"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

const server = join(import.meta.dir, "../src/server")
const observers = {
  query: ["KEYS"],
  "proto-guard": ["STACK", "STORAGE"],
  body: ["requestBodyReaders"],
  "body-lane": [],
  "form-origin": [],
  http: [],
}

// Run the shipped paths with each runtime's globals, exposing private storage only inside the test realm.
const output = await Bun.build({
  entrypoints: Object.keys(observers).map((name) => join(server, `${name}.ts`)),
  format: "cjs",
  target: "node",
  define: { "process.env.NODE_ENV": "globalThis.process.env.NODE_ENV" },
  plugins: [
    {
      name: "inspect-retention",
      setup(build) {
        for (const [name, bindings] of Object.entries(observers)) {
          if (!bindings.length) continue
          build.onLoad({ filter: new RegExp(`[\\\\/]${name}\\.ts$`) }, async ({ path }) => ({
            loader: "ts",
            contents: `${await Bun.file(path).text()}\nexport {${bindings.join(",")}}\n`,
          }))
        }
      },
    },
  ],
})
if (!output.success) throw new AggregateError(output.logs)
const bundles = new Map(
  await Promise.all(
    output.outputs.map(
      async (file) => [file.path.split(/[\\/]/).at(-1), await file.text()] as const,
    ),
  ),
)

type Modules = {
  query: typeof import("../src/server/query.ts") & { KEYS: string[] }
  "proto-guard": typeof import("../src/server/proto-guard.ts") & {
    STACK: { length: number }
    STORAGE: unknown[]
  }
  body: typeof import("../src/server/body.ts") & {
    requestBodyReaders: (r: Request) => import("../src/server/body.ts").RawBodyReaders
  }
  "form-origin": typeof import("../src/server/form-origin.ts")
  http: typeof import("../src/server/http.ts")
  "body-lane": typeof import("../src/server/body-lane.ts")
}
function load<K extends keyof Modules>(name: K, globals: Record<string, unknown> = {}): Modules[K] {
  const code = bundles.get(`${name}.js`)
  if (!code) throw Error(`Missing test bundle ${name}`)
  const module = { exports: {} }
  const context = {
    module,
    exports: module.exports,
    Request,
    Response,
    Headers,
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    ReadableStream,
    TransformStream,
    AbortController,
    Blob,
    Promise,
    Error,
    process: { env: { NODE_ENV: "test" } },
    ...globals,
  }
  const observe = Array.isArray(globals.trace)
    ? 'for (const name of ["slice","indexOf","charCodeAt","trim","replaceAll","includes","startsWith"]) { const original=String.prototype[name]; String.prototype[name]=function(...args){ trace.push([name,...args].join("/")); return original.apply(this,args) } } const check=RegExp.prototype.test; RegExp.prototype.test=function(value){trace.push("test"); return check.call(this,value)}'
    : ""
  runInNewContext(`${observe}\n${code}`, context)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: each keyed entry is built directly from the corresponding TypeScript module above.
  return module.exports as Modules[K]
}
test("reused keys equal the slice asked for, in a table that never grows", () => {
  const q = load("query")
  const source = "__ab__cd__"
  expect(q.reusedKey(source, 2, 4)).toBe("ab")
  expect(q.reusedKey("ab", 0, 2)).toBe("ab")
  expect(q.reusedKey(source, 6, 8)).toBe("cd")
  expect(q.reusedKey(source, 2, 3)).toBe("a")
  expect(q.reusedKey(source, 2, 2)).toBe("")
  // Same slot (first, last and length agree), different text: the slot is replaced, never trusted.
  expect(q.reusedKey("axxb", 0, 4)).toBe("axxb")
  expect(q.reusedKey("ayyb", 0, 4)).toBe("ayyb")
  expect(q.reusedKey("axxb", 0, 4)).toBe("axxb")
  const long = "k".repeat(65)
  expect(q.reusedKey(long, 0, long.length)).toBe(long)
  expect(q.KEYS).not.toContain(long)
  for (let i = 0; i < 5000; i++) expect(q.reusedKey(`key${i}`, 0, `key${i}`.length)).toBe(`key${i}`)
  expect(q.KEYS.length).toBe(512)
})
test("the sweep stack releases every reference and bounds reused slots across requests", () => {
  for (const bun of [false, true]) {
    const { guardParsedValue: guard, STORAGE, STACK } = load("proto-guard", bun ? { Bun: {} } : {})
    expect(STACK === STORAGE).toBe(!bun)
    const visit = (n: number) =>
      guard(
        Array.from({ length: n }, () => ({})),
        "reject",
      )
    visit(1024)
    expect(STORAGE.length).toBe(bun ? 1024 : 0)
    expect(STORAGE.every((x) => x === undefined)).toBe(true)
    visit(1)
    expect(STORAGE.length).toBe(bun ? 1024 : 0)
    visit(1025)
    expect(STORAGE.length).toBe(0)
    for (const bad of [JSON.parse('{"__proto__":true}'), { constructor: { prototype: 0 } }]) {
      expect(() => guard([{}, bad], "reject")).toThrow()
      expect(STACK.length).toBe(0)
      expect(STORAGE.length).toBe(0)
    }
    const trap = {
      get field(): never {
        throw Error("getter")
      },
    }
    expect(() => guard([trap, trap, trap], "strip")).toThrow("getter")
    expect(() => visit(1)).not.toThrow()
    expect(STORAGE.length).toBe(bun ? 1 : 0)
  }
})
test("Deno uses text for a trusted frame, bytes for wrappers and streams for transfer encoding", async () => {
  const { readBoundedJsonSource: read } = load("body-lane", { Deno: {} })
  const status = (value: unknown) =>
    value && typeof value === "object" && "plain" in value
      ? Reflect.get(Object(value.plain), "status")
      : value
  const wrap = (value: unknown) => [status(value)]
  const reject = (err: unknown): never => {
    throw err
  }
  const make = (text?: () => Promise<string>) => ({
    method: "POST",
    url: "https://app.test/",
    headers: new Headers({ "content-length": "1" }),
    [Symbol.for("nifra.body.trustedFraming")]: true,
    json: async () => 99,
    arrayBuffer: async () => new Uint8Array([50]).buffer,
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([51]))
        c.close()
      },
    }),
    ...(text ? { text } : { text: undefined }),
  })
  for (const [text, want] of [
    [async () => "1", 1],
    [async () => "!", 400],
    [
      async () => {
        throw Error("closed")
      },
      400,
    ],
    [undefined, 2],
  ] as const) {
    expect(status(await read(make(text), 2))).toBe(want)
    expect(await read(make(text), 2, "reject", wrap, reject)).toEqual([want])
  }
  const chunked = make(async () => "1")
  chunked.headers.set("transfer-encoding", "chunked")
  expect(await read(chunked, 2)).toBe(3)
  const untrusted = make(async () => "1")
  Reflect.deleteProperty(untrusted, Symbol.for("nifra.body.trustedFraming"))
  expect(await read(untrusted, 2)).toBe(2)
})
test("production and Deno readers keep native stream consumption semantics", async () => {
  for (const globals of [{ Deno: {} }, { process: { env: { NODE_ENV: "production" } } }, {}]) {
    const lane = load("body", globals)
    const req = new Request("https://app/", { method: "POST", body: "x" })
    lane.markTransportCap(req, 2)
    lane.applyTransportCap(req, req)
    const raw = lane.rawBodySourceOf(req)
    const read = raw.json
    await req.body!.getReader().read()
    if ("process" in globals || "Deno" in globals) {
      expect(raw.json).toBe(read)
    } else {
      expect(() => raw.json()).toThrow("stream")
      expect(() => raw.body).toThrow("stream")
    }
  }
})
test("media-type fast paths avoid allocating a normalized essence", () => {
  const trace: string[] = []
  const q = load("query", { trace })
  const check = (type: string, accepted: boolean, slow: boolean) => {
    trace.length = 0
    expect(q.isJsonMediaType(type)).toBe(accepted)
    expect(trace.includes("trim")).toBe(slow)
  }
  for (const type of [
    "application/json",
    "application/json; charset=utf-8",
    "application/json;charset=UTF-8",
  ]) {
    check(type, true, false)
    expect(trace).toHaveLength(0)
  }
  check("application/json \t", true, false)
  check("application/json \t;", true, false)
  check("application/jsonx", false, true)
  check("application/json-more", false, true)
  check("application/json+json", true, false)
  check("application/+json", true, false)
  check("application/a+json\t ;x", true, false)
  check("application/a+json ;x", true, false)
  check("application/ ", false, true)
  check("application/", false, true)
  check("text/a+json", false, true)
  check("application/xx+json-extra", false, true)
  check("application/ a+json", false, true)
  check("APPLICATION/FOO+JSON", true, true)
  for (const type of [
    "application/x-www-form-urlencoded",
    "application/x-www-form-urlencoded; charset=utf-8",
  ]) {
    trace.length = 0
    expect(q.isUrlEncodedForm(type)).toBe(true)
    expect(trace.includes("trim")).toBe(false)
  }
})
test("plain query fields skip decoding and empty fields require no second scan", () => {
  const trace: string[] = []
  let decodes = 0
  const q = load("query", {
    trace,
    decodeURIComponent(s: string) {
      decodes++
      return decodeURIComponent(s)
    },
  })
  trace.length = 0
  expect(q.queryObjectOf("a=b&")).toEqual({ a: "b" })
  expect(trace.filter((s) => s.startsWith("includes/"))).toHaveLength(2)
  expect(trace.filter((s) => s.startsWith("indexOf/&"))).toHaveLength(1)
  trace.length = 0
  expect(q.queryObjectOf("x=y+z&space%20key=end")).toEqual({ x: "y z", "space key": "end" })
  expect(decodes).toBe(1)
  expect(trace.filter((s) => s.startsWith("replaceAll/"))).toHaveLength(1)
})
test("headerless JSON errors omit the headers member and paths never read past the URL", () => {
  const trace: string[] = []
  const http = load("http", {
    trace,
    Response: class extends Response {
      static override json(value: unknown, init?: ResponseInit) {
        expect(init).toEqual({ status: 400 })
        expect(Object.hasOwn(init!, "headers")).toBe(false)
        return Response.json(value, init)
      }
    },
  })
  http.jsonError(400, "bad")
  trace.length = 0
  expect(http.pathnameOf("/a")).toBe("/a")
  expect(trace).not.toContain("charCodeAt/2")
  trace.length = 0
  expect(http.urlPartsOf("/abc")).toEqual({ pathname: "/abc", search: "" })
  expect(trace.filter((step) => step.startsWith("slice/"))).toEqual(["slice/0/4"])
  const lane = load("form-origin")
  expect(
    lane.formOriginAllowed(
      new Request("https://app/", { headers: { origin: "https://other/" } }),
      undefined,
    ),
  ).toBe(false)
})
test("transport slots are optional on request shims", async () => {
  const lane = load("body")
  const req = new Request("https://app/")
  const shim = Object.assign(Object.create(null), {
    headers: req.headers,
    arrayBuffer: req.arrayBuffer.bind(req),
    json: req.json.bind(req),
  })
  expect(lane.requestBodyReaders(shim).body).toBeNull()
  lane.markTransportCap(req, 2)
  const key = Object.getOwnPropertySymbols(req).find(
    (s) => s.description === "nifra.body.transportCap",
  )
  expect(key).toBeDefined()
  Reflect.set(req, key!, "2")
  expect(lane.transportCapOf(req)).toBeUndefined()
})
test("media type scans stay inside the subtype and never overrun whitespace", () => {
  const trace: string[] = []
  const lane = load("query", { trace })
  for (const [type, forbidden] of [
    ["application/json ", "charCodeAt/17"],
    ["application/", "charCodeAt/11"],
    ["application/ ", "charCodeAt/11"],
  ] as const) {
    trace.length = 0
    lane.isJsonMediaType(type)
    expect(trace).not.toContain(forbidden)
  }
  expect(lane.isJsonMediaType("1234567890123456")).toBe(false)
  expect(lane.isJsonMediaType("otherprefix/+json")).toBe(false)
})
test("the parser propagates non-Error rejections without classifying them as client failures", async () => {
  const lane = load("body", {
    JSON: {
      parse() {
        throw "json failure"
      },
    },
    Response: class extends Response {
      override formData(): Promise<FormData> {
        return Promise.reject("form failure")
      }
    },
  })
  const req = new Request("https://app/", { method: "POST", body: "x" })
  lane.markTransportCap(req, 2)
  lane.applyTransportCap(req, req)
  await expect(req.json()).rejects.toBe("json failure")
  await expect(req.formData()).rejects.toBe("form failure")
})
test("primitive inputs never consume a sweep slot", () => {
  const { guardParsedValue: guard, STORAGE } = load("proto-guard", { Bun: {} })
  guard(null, "reject")
  expect(STORAGE).toHaveLength(0)
  guard(0, "reject")
  expect(STORAGE).toHaveLength(0)
  guard([0, 1, null, null, true], "strip")
  expect(STORAGE).toHaveLength(1)
})
