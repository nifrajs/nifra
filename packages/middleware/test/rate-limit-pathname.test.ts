import { expect, test } from "bun:test"
import { MemoryStore, rateLimitTiers } from "../src/index.ts"

test("a target starting `//` keeps its first segment when dot segments are resolved", async () => {
  const limiter = rateLimitTiers({
    store: new MemoryStore(),
    key: () => "client",
    floor: { max: 2, windowMs: 60_000 },
    tiers: [{ prefix: "/api", max: 5, windowMs: 60_000 }],
  })
  const keyFor = (target: string) => {
    // A `Request` resolves dot segments itself; an adapter handing over a raw target does not.
    const request = new Request("http://x/")
    Object.defineProperty(request, "url", { value: target })
    return limiter.keyOf(request)
  }
  const floor = await keyFor("//other/api/x")
  expect(await keyFor("/api/x")).not.toBe(floor)
  expect(await keyFor("//other/api/./x")).toBe(floor)
})
