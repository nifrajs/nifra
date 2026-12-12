import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { buildSchema, GraphQLInt, GraphQLObjectType, GraphQLSchema, GraphQLString } from "graphql"
import { createPubSub, graphqlWebSocket, respondGraphql } from "../src/index.ts"

const schema = buildSchema(`
  type Query {
    hello: String
    whoami: String
    boom: String
  }
  type Mutation {
    echo(msg: String!): String
  }
`)

const rootValue = {
  hello: () => "world",
  whoami: (_args: unknown, ctx: { who?: string } | undefined) => ctx?.who ?? "anon",
  boom: () => {
    throw new Error("kaboom")
  },
  echo: ({ msg }: { msg: string }) => msg,
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://x/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

describe("respondGraphql HTTP", () => {
  test("a POST that is not JSON is refused before the body is read, so a form cannot mutate", async () => {
    let writes = 0
    const writable = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: "Query",
        fields: { ok: { type: GraphQLString, resolve: () => "ok" } },
      }),
      mutation: new GraphQLObjectType({
        name: "Mutation",
        fields: { write: { type: GraphQLString, resolve: () => String(++writes) } },
      }),
    })
    const form = (type: string, body: string) =>
      new Request("http://x/graphql", {
        method: "POST",
        headers: { "content-type": type, origin: "https://hostile.example" },
        body,
      })
    for (const [type, body] of [
      ["application/x-www-form-urlencoded", "query=mutation%20%7B%20write%20%7D"],
      ["text/plain", JSON.stringify({ query: "mutation { write }" })],
      [
        "multipart/form-data; boundary=b",
        '--b\r\nContent-Disposition: form-data; name="query"\r\n\r\nmutation { write }\r\n--b--',
      ],
    ] as const) {
      const res = await respondGraphql(form(type, body), { schema: writable })
      expect({ type, status: res.status }).toEqual({ type, status: 415 })
    }
    expect(writes).toBe(0)
    const json = await respondGraphql(
      form("application/json; charset=utf-8", JSON.stringify({ query: "mutation { write }" })),
      { schema: writable },
    )
    expect(json.status).toBe(200)
    expect(writes).toBe(1)
  })

  test("executes a query", async () => {
    const res = await respondGraphql(post({ query: "{ hello }" }), { schema, rootValue })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/graphql-response+json")
    expect(await res.json()).toEqual({ data: { hello: "world" } })
  })

  test("executes a mutation", async () => {
    const res = await respondGraphql(post({ query: 'mutation { echo(msg: "hi") }' }), {
      schema,
      rootValue,
    })
    expect(await res.json()).toEqual({ data: { echo: "hi" } })
  })

  test("field error is a 200 with data:null + errors", async () => {
    const res = await respondGraphql(post({ query: "{ boom }" }), { schema, rootValue })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: unknown; errors: unknown[] }
    expect(body.data).toEqual({ boom: null })
    expect(body.errors).toHaveLength(1)
  })

  test("validation error is a 400", async () => {
    const res = await respondGraphql(post({ query: "{ nope }" }), { schema, rootValue })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { errors: unknown[]; data?: unknown }
    expect(body.errors).toHaveLength(1)
    expect(body.data).toBeUndefined()
  })

  test("introspection: false refuses __schema and __type with a 400; __typename still resolves", async () => {
    for (const query of [
      "{ __schema { queryType { name } } }",
      '{ __type(name: "Query") { name } }',
    ]) {
      const open = await respondGraphql(post({ query }), { schema, rootValue })
      expect(open.status).toBe(200)
      const closed = await respondGraphql(post({ query }), {
        schema,
        rootValue,
        introspection: false,
      })
      expect(closed.status).toBe(400)
      const body: unknown = await closed.json()
      expect(body).not.toHaveProperty("data")
      expect(JSON.stringify(body)).toContain("introspection has been disabled")
    }
    const typename = await respondGraphql(post({ query: "{ __typename }" }), {
      schema,
      rootValue,
      introspection: false,
    })
    expect(await typename.json()).toEqual({ data: { __typename: "Query" } })
  })

  test("syntax error is a 400", async () => {
    const res = await respondGraphql(post({ query: "{ hello" }), { schema, rootValue })
    expect(res.status).toBe(400)
  })

  test("missing query is a 400", async () => {
    const res = await respondGraphql(post({ variables: {} }), { schema, rootValue })
    expect(res.status).toBe(400)
  })

  test("injects nifra-derived context into resolvers", async () => {
    const res = await respondGraphql(post({ query: "{ whoami }" }), {
      schema,
      rootValue,
      context: () => ({ who: "injected" }),
    })
    expect(await res.json()).toEqual({ data: { whoami: "injected" } })
  })

  test("authorize:false short-circuits with 401", async () => {
    const res = await respondGraphql(post({ query: "{ hello }" }), {
      schema,
      rootValue,
      authorize: () => false,
    })
    expect(res.status).toBe(401)
  })

  test("body over the cap is rejected (not executed)", async () => {
    const big = "x".repeat(5000)
    const res = await respondGraphql(post({ query: "{ hello }", variables: { pad: big } }), {
      schema,
      rootValue,
      maxBodyBytes: 100,
    })
    expect(res.status).not.toBe(200)
  })

  test("legacy json mode always answers 200", async () => {
    const res = await respondGraphql(post({ query: "{ nope }" }), {
      schema,
      rootValue,
      legacyJsonResponse: true,
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/json")
  })

  test("OPTIONS preflight is 204 with CORS", async () => {
    const res = await respondGraphql(new Request("http://x/graphql", { method: "OPTIONS" }), {
      schema,
      rootValue,
    })
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
  })
})

describe("respondGraphql GET", () => {
  test("runs a query from the query string", async () => {
    const res = await respondGraphql(
      new Request("http://x/graphql?query=%7B%20hello%20%7D", { method: "GET" }),
      { schema, rootValue },
    )
    expect(await res.json()).toEqual({ data: { hello: "world" } })
  })

  test("rejects a mutation over GET with 405", async () => {
    const q = encodeURIComponent('mutation { echo(msg: "x") }')
    const res = await respondGraphql(
      new Request(`http://x/graphql?query=${q}`, { method: "GET" }),
      { schema, rootValue },
    )
    expect(res.status).toBe(405)
  })
})

// A minimal subscription schema: `count` yields 1..n from an async iterator.
function subscriptionSchema(source: () => AsyncIterableIterator<number>): GraphQLSchema {
  return new GraphQLSchema({
    query: new GraphQLObjectType({
      name: "Query",
      fields: { ping: { type: GraphQLString, resolve: () => "pong" } },
    }),
    subscription: new GraphQLObjectType({
      name: "Subscription",
      fields: {
        count: {
          type: GraphQLInt,
          subscribe: () => source(),
          resolve: (payload: number) => payload,
        },
      },
    }),
  })
}

describe("graphql-ws bridge + pubsub", () => {
  test("drives a subscription to completion over the nifra ws lifecycle", async () => {
    const pubsub = createPubSub<number>()
    const schemaWs = subscriptionSchema(() => pubsub.subscribe("count"))
    const handler = graphqlWebSocket({ schema: schemaWs })

    const sent: string[] = []
    const fakeWs = {
      send: (data: string | ArrayBufferView | ArrayBuffer) => {
        sent.push(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer))
      },
      close: () => {},
      readyState: 1,
      subscribe: () => {},
      unsubscribe: () => {},
      raw: { protocol: "graphql-transport-ws" },
      data: handler.upgrade!({
        req: new Request("http://x/graphql"),
        params: {},
        query: {},
        cookies: {},
        env: {},
        signal: new AbortController().signal,
        waitUntil: () => {},
        boundedBody: async () => new Uint8Array(),
        boundedJson: async () => ({}),
      } as never),
    }

    handler.open!(fakeWs as never)
    // message() is fire-and-forget (a live subscription never resolves its handler), so we drive by
    // frames + waits, not awaits.
    handler.message!(fakeWs as never, JSON.stringify({ type: "connection_init" }))
    await new Promise((r) => setTimeout(r, 5))
    handler.message!(
      fakeWs as never,
      JSON.stringify({ id: "1", type: "subscribe", payload: { query: "subscription { count }" } }),
    )
    await new Promise((r) => setTimeout(r, 5))
    pubsub.publish("count", 1)
    pubsub.publish("count", 2)
    await new Promise((r) => setTimeout(r, 20))

    const parsed = sent.map((s) => JSON.parse(s) as { type: string; payload?: { data?: unknown } })
    expect(parsed.some((m) => m.type === "connection_ack")).toBe(true)
    const nexts = parsed.filter((m) => m.type === "next")
    expect(nexts.map((m) => m.payload?.data)).toEqual([{ count: 1 }, { count: 2 }])
  })
})

// Guardrail: never log query text, variables or bodies. The one shape allowed is a fixed label plus
// the error an app hook threw.
describe("privacy guardrail", () => {
  test("every console call logs a fixed label and a thrown error, nothing else", async () => {
    const files = ["http.ts", "ws.ts", "context.ts", "pubsub.ts", "index.ts"]
    for (const f of files) {
      const src = await Bun.file(new URL(`../src/${f}`, import.meta.url)).text()
      for (const line of src.split("\n").filter((text) => /\bconsole\b/.test(text))) {
        expect(line.trim()).toMatch(/^console\.error\("\[nifra\/graphql\] [^"]+", err\)$/)
      }
    }
  })
})

describe("respondGraphql execution deadline", () => {
  const waiting = () => {
    const seen: { signal?: AbortSignal | undefined } = {}
    const resolving = Promise.withResolvers<void>()
    const slowSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: "Query",
        fields: {
          slow: {
            type: GraphQLString,
            resolve: (_source, _args, _context, info) => {
              const signal = info.getAbortSignal()
              seen.signal = signal
              resolving.resolve()
              return new Promise((_resolve, reject) =>
                signal?.addEventListener("abort", () => reject(signal.reason)),
              )
            },
          },
        },
      }),
    })
    return { seen, slowSchema, resolving: resolving.promise }
  }

  test("a timeout answers 504 and aborts the signal the resolver holds", async () => {
    const { seen, slowSchema } = waiting()
    const res = await respondGraphql(post({ query: "{ slow }" }), {
      schema: slowSchema,
      executionTimeoutMs: 20,
    })
    expect(res.status).toBe(504)
    expect(seen.signal?.aborted).toBe(true)
  })

  test("an aborted request aborts the resolver's signal", async () => {
    const { seen, slowSchema, resolving } = waiting()
    const client = new AbortController()
    const request = new Request(post({ query: "{ slow }" }), { signal: client.signal })
    const responding = respondGraphql(request, { schema: slowSchema })
    await resolving
    client.abort()
    expect(seen.signal?.aborted).toBe(true)
    await responding
  })
})

describe("an authorize hook that throws", () => {
  let logged: ReturnType<typeof spyOn<Console, "error">>
  beforeEach(() => {
    logged = spyOn(console, "error").mockImplementation(() => {})
  })
  afterEach(() => {
    logged.mockRestore()
  })

  test("logs the error and refuses the socket", async () => {
    const cause = new Error("session store down")
    const handler = graphqlWebSocket({
      schema,
      authorize: () => {
        throw cause
      },
    })
    const closed = Promise.withResolvers<number | undefined>()
    const socket = {
      send: () => {},
      close: (code?: number) => closed.resolve(code),
      readyState: 1,
      subscribe: () => {},
      unsubscribe: () => {},
      raw: { protocol: "graphql-transport-ws" },
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: upgrade reads only `req`
      data: handler.upgrade!({ req: new Request("http://x/graphql") } as never),
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the members the bridge calls
    handler.open!(socket as never)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the same socket
    handler.message!(socket as never, JSON.stringify({ type: "connection_init" }))
    expect(await closed.promise).toBe(4403)
    expect(logged.mock.calls).toEqual([["[nifra/graphql] connection hook threw", cause]])
  })

  test("answers a masked 500 without reading the body, and hands formatError the cause", async () => {
    const cause = Object.assign(new Error("session store down"), { extensions: { host: "db-1" } })
    const request = post({ query: "{ hello }" })
    const seen: unknown[] = []
    const options = {
      schema,
      rootValue,
      authorize: () => {
        throw cause
      },
    }
    const res = await respondGraphql(request, options)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ errors: [{ message: "Internal server error." }] })
    expect(request.bodyUsed).toBe(false)
    expect(logged.mock.calls).toEqual([["[nifra/graphql] authorize threw", cause]])

    await respondGraphql(post({ query: "{ hello }" }), {
      ...options,
      formatError: (error) => {
        seen.push(error.originalError)
        return { message: error.message }
      },
    })
    expect(seen).toEqual([cause])
  })

  test("passes a thrown Response through", async () => {
    const res = await respondGraphql(post({ query: "{ hello }" }), {
      schema,
      rootValue,
      authorize: async () => {
        throw new Response("slow down", { status: 429 })
      },
    })
    expect(res.status).toBe(429)
    expect(logged).not.toHaveBeenCalled()
  })

  test("answers a 500 for a thrown value that has no string form", async () => {
    const cause: unknown = Object.create(null)
    const seen: unknown[] = []
    const res = await respondGraphql(post({ query: "{ hello }" }), {
      schema,
      rootValue,
      authorize: () => {
        throw cause
      },
      formatError: (error) => {
        seen.push(error.originalError?.cause)
        return { message: error.message }
      },
    })
    expect(res.status).toBe(500)
    expect(seen[0]).toBe(cause)
  })
})

test("authorize refuses a request before its body is read", async () => {
  const request = post("{not json")
  const res = await respondGraphql(request, { schema, rootValue, authorize: () => false })
  expect(res.status).toBe(401)
  expect(request.bodyUsed).toBe(false)
})

describe("respondGraphql HTTP edge cases", () => {
  test("validates maxBodyBytes and executionTimeoutMs", async () => {
    await expect(
      respondGraphql(post({ query: "{ hello }" }), { schema, maxBodyBytes: -1 }),
    ).rejects.toThrow(/maxBodyBytes/)
    await expect(
      respondGraphql(post({ query: "{ hello }" }), { schema, executionTimeoutMs: -1 }),
    ).rejects.toThrow(/executionTimeoutMs/)
  })

  test("enforces allowedOrigins CORS rules", async () => {
    const opts = { schema, rootValue, allowedOrigins: ["https://allowed.example"] }

    const noOrigin = await respondGraphql(post({ query: "{ hello }" }), opts)
    expect(noOrigin.status).toBe(200)
    expect(noOrigin.headers.get("vary")).toBe("Origin")
    expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull()

    const allowed = await respondGraphql(
      post({ query: "{ hello }" }, { origin: "https://allowed.example" }),
      opts,
    )
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://allowed.example")

    const blocked = await respondGraphql(
      post({ query: "{ hello }" }, { origin: "https://evil.example" }),
      opts,
    )
    expect(blocked.status).toBe(403)
  })

  test("handles GET parameter errors, variables parsing, and unsupported HTTP methods", async () => {
    const missingQuery = await respondGraphql(new Request("http://x/graphql"), {
      schema,
      rootValue,
    })
    expect(missingQuery.status).toBe(400)

    const badJsonVars = await respondGraphql(
      new Request("http://x/graphql?query=%7Bhello%7D&variables=%7Bbad"),
      { schema, rootValue },
    )
    expect(badJsonVars.status).toBe(400)

    const arrayVars = await respondGraphql(
      new Request("http://x/graphql?query=%7Bhello%7D&variables=%5B1%5D"),
      { schema, rootValue },
    )
    expect(arrayVars.status).toBe(400)

    const nullVars = await respondGraphql(
      new Request("http://x/graphql?query=%7Bhello%7D&variables=null"),
      { schema, rootValue },
    )
    expect(nullVars.status).toBe(200)

    const objVars = await respondGraphql(
      new Request("http://x/graphql?query=%7Bhello%7D&variables=%7B%22a%22%3A1%7D"),
      { schema, rootValue },
    )
    expect(objVars.status).toBe(200)

    const putRes = await respondGraphql(new Request("http://x/graphql", { method: "PUT" }), {
      schema,
      rootValue,
    })
    expect(putRes.status).toBe(405)
    expect(putRes.headers.get("allow")).toBe("GET, POST")
  })

  test("handles malformed POST bodies, non-string variables, request limits, and context/execution errors", async () => {
    const arrayBody = await respondGraphql(post([]), { schema, rootValue })
    expect(arrayBody.status).toBe(400)

    const badJsonBody = await respondGraphql(post("{not-json"), { schema, rootValue })
    expect(badJsonBody.status).toBe(400)

    const numVars = await respondGraphql(post({ query: "{ hello }", variables: 123 }), {
      schema,
      rootValue,
    })
    expect(numVars.status).toBe(400)

    const tooLong = await respondGraphql(post({ query: "{ hello }" }), {
      schema,
      rootValue,
      maxQueryBytes: 3,
    })
    expect(tooLong.status).toBe(413)

    const ctxThrow = await respondGraphql(post({ query: "{ hello }" }), {
      schema,
      rootValue,
      context: () => {
        throw new Error("ctx boom")
      },
    })
    expect(ctxThrow.status).toBe(500)

    const { GraphQLError } = await import("graphql")
    const execGqlThrow = await respondGraphql(post({ query: "{ hello }" }), {
      schema,
      rootValue: {
        hello: () => {
          throw new GraphQLError("explicit gql error")
        },
      },
      // Force execution promise/throw outside field wrapping via custom context or abort
    })
    expect(execGqlThrow.status).toBe(200)
  })
})
