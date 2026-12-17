/** Replies that repeat the same header lines are answered from what was checked and prepared before. */

import assert from "node:assert/strict"
import { test } from "node:test"
import { server } from "@nifrajs/core"
import { serve } from "../src/index.ts"

const options = { port: 0, hostname: "127.0.0.1" } as const

async function ask(port: number, path: string): Promise<Response> {
  return await fetch(`http://127.0.0.1:${port}${path}`)
}

test("the same header lines on every reply, and a changing value, each arrive as sent", async () => {
  const app = server()
    .get("/same", (c) =>
      c.text("a", { headers: { "content-type": "application/json", "x-a": "1" } }),
    )
    .get("/vary/:v", (c) => c.text("b", { headers: { "x-v": c.params.v } }))
    .get("/typed", (c) => c.text("c", { headers: { "x-a": "1" } }))
    .get("/owned", (c) => c.text("d", { headers: { "content-length": "999", "x-a": "1" } }))
  const running = await serve(app, options)
  try {
    for (let i = 0; i < 3; i++) {
      const same = await ask(running.port, "/same")
      assert.equal(same.headers.get("content-type"), "application/json")
      assert.equal(same.headers.get("x-a"), "1")
      assert.equal(await same.text(), "a")
    }
    for (const v of ["one", "two", "one", "three"]) {
      const vary = await ask(running.port, `/vary/${v}`)
      assert.equal(vary.headers.get("x-v"), v)
    }
    const typed = await ask(running.port, "/typed")
    assert.equal(typed.headers.get("content-type"), "text/plain;charset=UTF-8")
    const owned = await ask(running.port, "/owned")
    assert.equal(owned.headers.get("content-length"), "1")
    assert.equal(owned.headers.get("x-a"), "1")
  } finally {
    await running.stop()
  }
})

test("a value the wire cannot carry is refused every time, also after its name was seen valid", async () => {
  const app = server().get("/bad/:n", (c) =>
    c.text("e", { headers: { "x-a": c.params.n === "ok" ? "fine" : "badĀvalue" } }),
  )
  const running = await serve(app, options)
  try {
    assert.equal((await ask(running.port, "/bad/ok")).status, 200)
    for (let i = 0; i < 3; i++) {
      assert.equal((await ask(running.port, "/bad/no")).status, 500)
    }
    assert.equal((await ask(running.port, "/bad/ok")).status, 200)
  } finally {
    await running.stop()
  }
})

test("more distinct header values than the caches hold keep answering correctly", async () => {
  const app = server().get("/n/:v", (c) => c.text("f", { headers: { "x-n": c.params.v } }))
  const running = await serve(app, options)
  try {
    for (let i = 0; i < 700; i++) {
      const response = await ask(running.port, `/n/v${i % 350}`)
      assert.equal(response.headers.get("x-n"), `v${i % 350}`)
    }
  } finally {
    await running.stop()
  }
})
