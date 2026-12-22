import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { server } from "@nifrajs/core"
import { serve } from "../src/index.ts"
import { parseHead, raw } from "./support.ts"

const app = () =>
  server()
    .get("/u", () => ({ ok: true }))
    .get("/v", (c) => ({ url: c.req.url }))

const get = async (
  port: number,
  host: string,
  path = "/u",
): Promise<{ status: number; body: string }> => {
  const { status, body } = parseHead(
    await raw(
      port,
      `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
      (r) => r.includes("}") || r.includes("Bad Request"),
    ),
  )
  return { status, body }
}

test("by default Host is left to the engine and to req.url", async () => {
  const running = await serve(app(), { port: 0, hostname: "127.0.0.1" })
  try {
    const ok = await get(running.port, "Example.TEST:8080", "/v")
    assert.equal(ok.status, 200)
    assert.equal(JSON.parse(ok.body).url, "http://example.test:8080/v")
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

test("by default a Host cannot give req.url a path the router did not see", async () => {
  const running = await serve(app(), { port: 0, hostname: "127.0.0.1" })
  try {
    for (const host of ["evil.test/public?", "evil.test/public#", "a\\b", "user@evil.test"]) {
      assert.equal((await get(running.port, host, "/v")).status, 400, host)
    }
    const empty = await get(running.port, "", "/v")
    assert.equal(JSON.parse(empty.body).url, "http://localhost/v")
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

test("a Host no URL can be built on is refused, not a server error", async () => {
  for (const options of [{}, { validateHost: true }]) {
    const running = await serve(app(), { port: 0, hostname: "127.0.0.1", ...options })
    try {
      // The last two pass every syntax check; only the URL parser rejects them.
      const hosts = ["bad host", "h:99999", ":80", "[::1", "a:b", "999.999.999.999", "foo.09"]
      for (const host of hosts) {
        assert.equal((await get(running.port, host, "/v")).status, 400, host)
      }
      assert.equal((await get(running.port, "example.test", "/v")).status, 200)
    } finally {
      await running.stop({ drainMs: 50 })
    }
  }
})

test("validateHost: true refuses a malformed Host and normalizes a valid one", async () => {
  const running = await serve(app(), { port: 0, hostname: "127.0.0.1", validateHost: true })
  try {
    assert.equal((await get(running.port, "example.test:99999")).status, 400)
    const ok = await get(running.port, "Example.TEST", "/v")
    assert.equal(ok.status, 200)
    assert.equal(JSON.parse(ok.body).url, "http://example.test/v")
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

test("validateHost answers every Host as a policed server that normalizes each one does", async () => {
  const hosts = [
    "example.test",
    "Example.TEST",
    "EXAMPLE.COM:080",
    "example.test:8080",
    "example.test:0080",
    "example.test:80",
    "example.test:0",
    "example.test:00",
    "example.test:65535",
    "example.test:65536",
    "example.test:099999",
    "example.test:",
    "example.test:8a",
    "example.test:1:2",
    "example.test.",
    "a_b-c.d9",
    "9.9.9.9:0443",
    ":80",
    "[::1]",
    "[::1]:8080",
    "[::1]:0443",
    "[::FFFF:1.2.3.4]",
    "[::ffff:1.2.3.4]:99",
    "[0:0:0:0:0:0:0:1]",
    "[1:2]",
    "[::1",
    "[::1]x",
    "[fe80::1%25eth0]",
    "exa mple.test",
    "ex%61mple.test",
    "exämple.test",
  ]
  const fast = await serve(app(), { port: 0, hostname: "127.0.0.1", validateHost: true })
  const policed = await serve(app(), {
    port: 0,
    hostname: "127.0.0.1",
    allowedHosts: () => true,
  })
  try {
    for (const host of hosts) {
      const a = await get(fast.port, host, "/v")
      const b = await get(policed.port, host, "/v")
      assert.equal(a.status, b.status, `${host}: status`)
      if (a.status === 200) assert.equal(JSON.parse(a.body).url, JSON.parse(b.body).url, host)
    }
  } finally {
    await fast.stop({ drainMs: 50 })
    await policed.stop({ drainMs: 50 })
  }
})

test("validateHost: a URL first read after the response still carries the Host", async () => {
  const seen = Promise.withResolvers<string>()
  const running = await serve(
    server().get("/late", (c) => {
      c.waitUntil(
        (async () => {
          await sleep(30)
          seen.resolve(c.req.url)
        })(),
      )
      return { ok: true }
    }),
    { port: 0, hostname: "127.0.0.1", validateHost: true },
  )
  try {
    assert.equal((await get(running.port, "example.test:8080", "/late")).status, 200)
    assert.equal(await seen.promise, "http://example.test:8080/late")
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

test("a Host policy turns the check on", async () => {
  const running = await serve(app(), {
    port: 0,
    hostname: "127.0.0.1",
    allowedHosts: ["example.test"],
  })
  try {
    assert.equal((await get(running.port, "example.test:99999")).status, 400)
    assert.equal((await get(running.port, "example.test")).status, 200)
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

test("validateHost takes a boolean and not alongside a Host policy", () => {
  const base = { port: 0, hostname: "127.0.0.1" }
  assert.throws(
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a malformed option, to prove the runtime refuses what the type already would.
    () => serve(app(), { ...base, validateHost: 0 as never }),
    TypeError,
  )
  assert.throws(
    () => serve(app(), { ...base, validateHost: false, allowedHosts: ["example.test"] }),
    TypeError,
  )
  assert.throws(
    () => serve(app(), { ...base, validateHost: false, canonicalHost: "example.test" }),
    TypeError,
  )
})
