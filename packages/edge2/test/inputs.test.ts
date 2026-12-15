import { expect, test } from "bun:test"
import { type StandardSchemaV1, server } from "../src/index.ts"
import { inputs } from "../src/inputs.ts"

const text: StandardSchemaV1<string> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "string" ? { value } : { issues: [{ message: "expected string" }] },
  },
}
function field(key: string): StandardSchemaV1<unknown, string> {
  return {
    "~standard": {
      version: 1,
      vendor: "test",
      validate(value) {
        return text["~standard"].validate(
          typeof value === "object" && value !== null && Object.hasOwn(value, key)
            ? Reflect.get(value, key)
            : undefined,
        )
      },
    },
  }
}

test("typed input readers preserve the first cookie, decoded params and capped body", async () => {
  const app = server({ maxBodyBytes: 12 }).post(
    "/user/:id",
    { body: text },
    inputs(
      {
        headers: field("x-mode"),
        params: field("id"),
        cookies: field("user"),
        query: field("tag"),
        response: text,
      },
      ({ input, body }) =>
        [input.headers, input.params, input.cookies, input.query, body].join("/"),
    ),
  )
  const send = (cookie: string, body: string) =>
    app.fetch(
      new Request("https://example.test/user/a%20b?tag=x", {
        method: "POST",
        headers: { "content-type": "application/json", "x-mode": "go", cookie },
        body: JSON.stringify(body),
      }),
    )
  expect(await (await send("user=first; user=second", "hello")).json()).toBe("go/a b/first/x/hello")
  expect((await send("__proto__=forged", "ok")).status).toBe(422)
  expect((await send("user=one", "this is too large")).status).toBe(413)
})

test("failed response validation cannot disclose handler data", async () => {
  const app = server().get(
    "/private",
    inputs({ response: text }, () => {
      // @ts-expect-error Exercise a malformed response from an untyped consumer.
      const invalid: string = { secret: "hidden" }
      return invalid
    }),
  )
  const response = await app.fetch(new Request("https://example.test/private"))
  expect(response.status).toBe(500)
  expect(await response.text()).not.toContain("hidden")
})

test("a rejected input short circuits the handler, including asynchronous validators", async () => {
  let hits = 0
  const query: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      async validate() {
        return { issues: [{ message: "rejected" }] }
      },
    },
  }
  const app = server().get(
    "/input",
    inputs({ query }, ({ input }) => {
      hits++
      return input.query
    }),
  )
  const res = await app.fetch(new Request("https://example.test/input?__proto__=pollution"))
  expect(res.status).toBe(422)
  expect(hits).toBe(0)
})

test("closed header schema reads only declared headers", async () => {
  const closedHeaders: StandardSchemaV1<unknown, string> & { readonly jsonSchema: object } = {
    jsonSchema: {
      type: "object",
      additionalProperties: false,
      properties: { "x-mode": { type: "string" } },
    },
    "~standard": {
      version: 1,
      vendor: "test",
      validate(value) {
        if (typeof value !== "object" || value === null) {
          return { issues: [{ message: "expected object" }] }
        }
        const keys = Object.keys(value)
        if (keys.length !== 1 || keys[0] !== "x-mode") {
          return { issues: [{ message: "unexpected headers" }] }
        }
        return text["~standard"].validate(Reflect.get(value, "x-mode"))
      },
    },
  }
  const app = server().get(
    "/closed",
    inputs({ headers: closedHeaders }, ({ input }) => ({ mode: input.headers })),
  )
  const res = await app.fetch(
    new Request("https://example.test/closed", {
      headers: { "x-mode": "strict", "x-ignored": "noise" },
    }),
  )
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ mode: "strict" })
})
