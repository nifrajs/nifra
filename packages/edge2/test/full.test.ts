import { expect, test } from "bun:test"
import { server } from "../src/full.ts"

test("full edge server supports derive, beforeHandle, group, and onResponse", async () => {
  const app = server()
    .onResponse((res) => {
      const next = new Response(res.body, res)
      next.headers.set("x-edge-full", "1")
      return next
    })
    .group("/api", (g) =>
      g
        .derive((c) => ({ caller: c.header("x-caller") ?? "anon" }))
        .beforeHandle((c) =>
          c.header("x-deny") ? new Response("denied", { status: 403 }) : undefined,
        )
        .get("/hello", (c) => ({ caller: (c as { caller?: string }).caller })),
    )

  const ok = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-caller": "ada" } }),
  )
  expect(ok.status).toBe(200)
  expect(ok.headers.get("x-edge-full")).toBe("1")
  expect(await ok.json()).toEqual({ caller: "ada" })

  const denied = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-deny": "1" } }),
  )
  expect(denied.status).toBe(403)
  expect(denied.headers.get("x-edge-full")).toBe("1")
})
