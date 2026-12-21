import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { test } from "node:test"
import { server } from "@nifrajs/core/server"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, sendRaw, serveEngine } from "./helpers/targets.mjs"

test(
  "AsyncLocalStorage.enterWith() never leaks across pipelined/batched requests",
  NATIVE_TEST_OPTS,
  async () => {
    const als = new AsyncLocalStorage()
    const app = server()
      .get("/poison", () => {
        als.enterWith("LEAKED_SECRET")
        return "poisoned"
      })
      .get("/check", () => als.getStore() ?? "CLEAN")

    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      // Send both in one TCP write so they arrive in the exact same native batch.
      const raw = await sendRaw(
        running.port,
        "GET /poison HTTP/1.1\r\nHost: localhost\r\n\r\n" +
          "GET /check HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
      )
      assert.ok(raw.includes("poisoned"), "first request should complete")
      assert.ok(raw.includes("CLEAN"), `expected CLEAN store on second request, got:\n${raw}`)
      assert.ok(!raw.includes("LEAKED_SECRET"), "ALS store leaked across requests in same batch")
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "async handler body and headers stay isolated when later batches overwrite shared slabs",
  NATIVE_TEST_OPTS,
  async () => {
    const app = server().post("/hold", async (c) => {
      const tag = c.req.headers.get("x-tag")
      await new Promise((r) => setTimeout(r, 15))
      const body = await c.req.text()
      const tagAfter = c.req.headers.get("x-tag")
      return `${tag}:${tagAfter}:${body}`
    })

    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      const results = await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          fetch(`http://127.0.0.1:${running.port}/hold`, {
            method: "POST",
            headers: { "x-tag": `req-${i}`, "content-type": "text/plain" },
            body: `payload-${i}-` + "z".repeat(128),
          }).then((r) => r.json()),
        ),
      )
      for (let i = 0; i < results.length; i++) {
        assert.equal(results[i], `req-${i}:req-${i}:payload-${i}-` + "z".repeat(128))
      }
    } finally {
      await running.stop({ force: true })
    }
  },
)
