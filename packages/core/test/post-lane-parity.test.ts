import { describe, expect, test } from "bun:test"
import { type StandardSchemaV1, server, silentLogger } from "../src/index.ts"

/**
 * A JSON POST reaches the handler two ways: a body Bun framed is read directly, any other request goes
 * through the general body reader. These hold both to one answer for every way the route can end.
 */

type Body = { readonly name: string }

type Validate = StandardSchemaV1<unknown, Body>["~standard"]["validate"]

const check = (value: unknown) =>
  typeof value === "object" && value !== null && "name" in value && typeof value.name === "string"
    ? { value: { name: value.name } }
    : { issues: [{ message: "expected a name" }] }

const schema = (validate: Validate): StandardSchemaV1<unknown, Body> => ({
  "~standard": { version: 1, vendor: "test", validate },
})

const sync = schema(check)
const later = schema(async (value) => check(value))
const broken = schema(() => {
  throw new Error("validator")
})
const rejecting = schema(async () => {
  throw new Error("validator")
})

/** A value the response renderer cannot write, so the failure comes after the handler. */
const circular = (): Record<string, unknown> => {
  const value: Record<string, unknown> = {}
  value.self = value
  return value
}

const app = server({ logger: silentLogger })
  .decorate("tag", "decorated")
  .post("/ok", { body: sync }, (c) => {
    c.set.status = 201
    c.set.headers["x-tag"] = c.tag
    return { name: c.body.name }
  })
  .post("/later", { body: later }, async (c) => ({ name: c.body.name, tag: c.tag }))
  .post("/broken-validator", { body: broken }, () => ({}))
  .post("/rejecting-validator", { body: rejecting }, () => ({}))
  .post("/throws", { body: sync }, () => {
    throw new Error("handler")
  })
  .post("/rejects", { body: sync }, async () => {
    throw new Error("handler")
  })
  .post("/throws-response", { body: sync }, () => {
    throw new Response("taken", { status: 409 })
  })
  .post("/unserializable", { body: sync }, () => circular())
  .post("/later-unserializable", { body: sync }, async () => circular())

const bodies = {
  valid: '{"name":"ada"}',
  "wrong shape": '{"name":1}',
  "proto key": '{"name":"ada","__proto__":{"admin":true}}',
  "bad JSON": "{oops",
}
const paths = [
  "/ok",
  "/later",
  "/broken-validator",
  "/rejecting-validator",
  "/throws",
  "/rejects",
  "/throws-response",
  "/unserializable",
  "/later-unserializable",
]

const answer = async (response: Response): Promise<string> =>
  `${response.status} ${response.headers.get("x-tag")} ${await response.text()}`

describe("a JSON POST answers the same through both body readers", () => {
  test("for every route and body", async () => {
    const instance = app.listen(0, { hostname: "127.0.0.1" })
    const direct: string[] = []
    const general: string[] = []
    try {
      for (const path of paths) {
        for (const [name, body] of Object.entries(bodies)) {
          const init = { method: "POST", headers: { "content-type": "application/json" }, body }
          const url = `http://127.0.0.1:${instance.port}${path}`
          direct.push(`${path} ${name}: ${await answer(await fetch(url, init))}`)
          general.push(`${path} ${name}: ${await answer(await app.fetch(new Request(url, init)))}`)
        }
      }
    } finally {
      instance.stop(true)
    }
    expect(direct).toEqual(general)
    expect(direct).toContain('/ok valid: 201 decorated {"name":"ada"}')
    expect(direct).toContain("/throws-response valid: 409 null taken")
  })
})
