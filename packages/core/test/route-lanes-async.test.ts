import { describe, expect, test } from "bun:test"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import { server } from "../src/server/server.ts"

const isOk = (value: unknown): boolean =>
  typeof value === "object" && value !== null && Reflect.get(value, "ok") === true

const syncSchema: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => (isOk(value) ? { value } : { issues: [{ message: "invalid" }] }),
  },
}

const asyncSchema: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: async (value) => (isOk(value) ? { value } : { issues: [{ message: "invalid" }] }),
  },
}

const rejectingSchema: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: async () => {
      throw new Error("validator down")
    },
  },
}

const throwingSchema: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: () => {
      throw new Error("validator threw")
    },
  },
}

const recover = { onValidationError: () => undefined }

const post = async (app: { fetch(request: Request): Response | Promise<Response> }, path: string) =>
  await app.fetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    }),
  )

describe("body-only lane after a validated body", () => {
  const app = server()
    .post("/async-sync-handler", { body: asyncSchema, ...recover }, (c) => ({ got: c.body }))
    .post("/async-async-handler", { body: asyncSchema, ...recover }, async (c) => ({ got: c.body }))
    .post("/async-handler-rejects", { body: asyncSchema, ...recover }, async () => {
      throw new Error("handler rejected")
    })
    .post("/async-handler-throws", { body: asyncSchema, ...recover }, () => {
      throw new Error("handler threw")
    })
    .post("/async-finalize-throws", { body: asyncSchema, ...recover }, async (c) => {
      c.set.headers["x-bad"] = "a\nb"
      return { ok: true }
    })
    .post("/async-validator-rejects", { body: rejectingSchema, ...recover }, () => "unreachable")
    .post("/sync-handler-rejects", { body: syncSchema, ...recover }, async () => {
      throw new Error("handler rejected")
    })
    .post("/sync-finalize-throws", { body: syncSchema, ...recover }, async (c) => {
      c.set.headers["x-bad"] = "a\nb"
      return { ok: true }
    })
    .post("/sync-validator-throws", { body: throwingSchema, ...recover }, () => "unreachable")

  test("an async validator that accepts reaches a sync or async handler", async () => {
    const syncAnswer = await post(app, "/async-sync-handler")
    expect(syncAnswer.status).toBe(200)
    expect(await syncAnswer.json()).toEqual({ got: { ok: true } })
    const asyncAnswer = await post(app, "/async-async-handler")
    expect(asyncAnswer.status).toBe(200)
    expect(await asyncAnswer.json()).toEqual({ got: { ok: true } })
  })

  test("a handler that rejects or throws answers 500", async () => {
    for (const path of [
      "/async-handler-rejects",
      "/async-handler-throws",
      "/sync-handler-rejects",
    ]) {
      expect((await post(app, path)).status).toBe(500)
    }
  })

  test("a result that cannot be serialized answers 500", async () => {
    expect((await post(app, "/async-finalize-throws")).status).toBe(500)
    expect((await post(app, "/sync-finalize-throws")).status).toBe(500)
  })

  test("a validator that rejects or throws answers 500", async () => {
    expect((await post(app, "/async-validator-rejects")).status).toBe(500)
    expect((await post(app, "/sync-validator-throws")).status).toBe(500)
  })
})

describe("query-only lane recovery", () => {
  test("a recovered query that the second validation rejects answers 500", async () => {
    let calls = 0
    const schema: StandardSchemaV1 = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: async () => {
          calls++
          if (calls > 1) throw new Error("second validation failed")
          return { issues: [{ message: "invalid" }] }
        },
      },
    }
    const app = server().get(
      "/q",
      { query: schema, onValidationError: async () => ({ q: "fixed" }) },
      (c) => c.query,
    )
    const answer = await app.fetch(new Request("http://localhost/q?q=bad"))
    expect(answer.status).toBe(500)
    expect(calls).toBe(2)
  })
})
