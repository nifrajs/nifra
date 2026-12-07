import { describe, expect, test } from "bun:test"
import { server } from "../src/index.ts"
import { residentBodyText } from "../src/server/resident-body-text.ts"
import {
  assertTransportTextBounded,
  createTransportCodecRegistry,
  decodeTransportFrame,
  decodeTransportResponse,
  encodeTransportFrame,
  encodeTransportResponse,
  plainJsonCodec,
  readBoundedBytes,
  TransportCodecError,
  takeBoundedResidentText,
} from "../src/transport-codec.ts"
import { richWireCodec } from "../src/transport-codec-rich.ts"
import { transportCodecs } from "../src/transport-plugin.ts"

/** A POST whose length-less body is still producing when a cap trips: its last chunk is never
 * pulled. */
function overCapPost(url: string, headers: Record<string, string> = {}): Request {
  let sent = 0
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ >= 2) return controller.close()
        controller.enqueue(new Uint8Array(65_536).fill(32))
      },
    }),
    duplex: "half",
  }
  return new Request(url, init)
}

/** Resolves with the response, or with "no response" once `ms` pass without one. */
function within(
  ms: number,
  response: Promise<Response> | Response,
): Promise<Response | "no response"> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<"no response">((resolve) => {
    timer = setTimeout(() => resolve("no response"), ms)
  })
  return Promise.race([Promise.resolve(response), deadline]).finally(() => clearTimeout(timer))
}

describe("versioned transport codecs", () => {
  test("negotiates versions and round-trips rich values across HTTP and frames", async () => {
    const rich = richWireCodec()
    const registry = createTransportCodecRegistry([plainJsonCodec, rich])
    const value = { at: new Date("2026-01-01T00:00:00.000Z"), count: 4n }

    expect(registry.negotiate(rich.mediaType)).toBe(rich)
    const response = encodeTransportResponse(value, rich)
    const decoded = await decodeTransportResponse(response, registry)
    expect(decoded).toEqual(value)
    expect(decodeTransportFrame(encodeTransportFrame(value, rich), registry)).toEqual(value)
  })

  test("fails closed on unknown versions and bounded oversized input", async () => {
    const registry = createTransportCodecRegistry([plainJsonCodec, richWireCodec()])
    expect(() => registry.forContentType("application/vnd.nifra.wire+json;v=2")).toThrow(
      TransportCodecError,
    )
    const response = new Response(JSON.stringify({ long: "x".repeat(64) }), {
      headers: { "content-type": plainJsonCodec.mediaType },
    })
    await expect(decodeTransportResponse(response, registry, { maxBytes: 8 })).rejects.toThrow(
      "transport payload exceeds",
    )
  })

  test.each([0, 1000])(
    "server negotiates the codec with a local timeout of %d ms",
    async (requestTimeoutMs) => {
      const rich = richWireCodec()
      const registry = createTransportCodecRegistry([plainJsonCodec, rich])
      const bodySchema = {
        "~standard": {
          version: 1 as const,
          vendor: "test",
          validate(value: unknown) {
            return value !== null &&
              typeof value === "object" &&
              (value as { at?: unknown }).at instanceof Date
              ? { value }
              : { issues: [{ message: "expected date" }] }
          },
        },
      }
      const app = server({ requestTimeoutMs })
        .use(transportCodecs(registry))
        .post("/echo", { body: bodySchema }, (c) => c.body)
      const value = { at: new Date("2026-02-03T00:00:00.000Z") }
      const response = await app.fetch(
        new Request("http://test/echo", {
          method: "POST",
          headers: { "content-type": rich.mediaType, accept: rich.mediaType },
          body: rich.encode(value),
        }),
      )
      expect(response.status).toBe(200)
      expect(await decodeTransportResponse(response, registry)).toEqual(value)
    },
  )

  test("a route's own bodyLimit applies to a body a codec decoded before routing", async () => {
    const rich = richWireCodec()
    const registry = createTransportCodecRegistry([plainJsonCodec, rich])
    const bodySchema = {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: (value: unknown) => ({ value }),
      },
    }
    const app = server()
      .use(transportCodecs(registry))
      .post("/small", { body: bodySchema, bodyLimit: 1024 }, () => "accepted")
    const post = (text: string) =>
      app.fetch(
        new Request("http://test/small", {
          method: "POST",
          headers: { "content-type": rich.mediaType },
          body: rich.encode({ s: text }),
        }),
      )
    expect((await post("x".repeat(100))).status).toBe(200)
    expect((await post("x".repeat(50_000))).status).toBe(413)
  })

  test("transport hooks preserve response controls and enforce their own request cap", async () => {
    const rich = richWireCodec()
    const registry = createTransportCodecRegistry([plainJsonCodec, rich])
    const bodySchema = {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: (value: unknown) => ({ value }),
      },
    }
    const app = server()
      .use(transportCodecs(registry, { maxBytes: 128 }))
      .post("/echo", { body: bodySchema }, (c) => {
        c.set.status = 201
        c.set.headers["x-transport"] = "rich"
        return c.body
      })

    const value = { count: 4n }
    const response = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType, accept: rich.mediaType },
        body: rich.encode(value),
      }),
    )
    expect(response.status).toBe(201)
    expect(response.headers.get("x-transport")).toBe("rich")
    expect(await decodeTransportResponse(response, registry)).toEqual(value)

    const oversized = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType },
        body: rich.encode({ value: "x".repeat(256) }),
      }),
    )
    expect(oversized.status).toBe(413)
  })

  test("normalizes malformed payloads to TransportCodecError instead of a native throw", async () => {
    const registry = createTransportCodecRegistry([plainJsonCodec, richWireCodec()])

    // A truncated frame: the envelope itself is not JSON. Before normalizing, `JSON.parse` raised a
    // bare `SyntaxError`, so the most likely hostile input was the one case that slipped past a
    // caller catching the documented error type.
    expect(() => decodeTransportFrame("{not json", registry)).toThrow(TransportCodecError)

    // A well-formed envelope whose inner payload is garbage - the second, separately-parsed layer.
    const badPayload = JSON.stringify({ codec: "json", version: 1, payload: "{nope" })
    expect(() => decodeTransportFrame(badPayload, registry)).toThrow(TransportCodecError)

    // Same guarantee on the HTTP path.
    const response = new Response("{not json", {
      headers: { "content-type": plainJsonCodec.mediaType },
    })
    await expect(decodeTransportResponse(response, registry)).rejects.toThrow(TransportCodecError)

    const invalidUtf8 = new Response(new Uint8Array([0xc3, 0x28]), {
      headers: { "content-type": plainJsonCodec.mediaType },
    })
    try {
      await decodeTransportResponse(invalidUtf8, registry)
      throw new Error("expected invalid UTF-8 to throw")
    } catch (error) {
      expect(error).toBeInstanceOf(TransportCodecError)
      expect((error as TransportCodecError).message).toContain("valid UTF-8")
      expect((error as TransportCodecError).cause).toBeInstanceOf(TypeError)
    }

    // The underlying parse failure stays diagnosable rather than being swallowed by the normalizer.
    try {
      decodeTransportFrame("{not json", registry)
      throw new Error("expected decodeTransportFrame to throw")
    } catch (error) {
      expect(error).toBeInstanceOf(TransportCodecError)
      expect((error as TransportCodecError).cause).toBeInstanceOf(SyntaxError)
    }
  })
})

// The lane's pass-through and failure edges. Each one decides whether a request reaches the handler
// at all, so "uncovered" here means the fail-closed behaviour was never actually observed.
describe("transport lane edges", () => {
  const rich = richWireCodec()
  const registry = () => createTransportCodecRegistry([plainJsonCodec, rich])
  const echo = () =>
    server()
      .use(transportCodecs(registry()))
      .post("/echo", (c) => c.json({ ok: true }))

  test("rejects a maxBytes that cannot bound anything", () => {
    // A negative or fractional cap silently disables the bound it exists to enforce, so it is refused
    // at construction rather than at the first oversized request.
    for (const maxBytes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => transportCodecs(registry(), { maxBytes })).toThrow(RangeError)
    }
    expect(() => transportCodecs(registry(), { maxBytes: 0 })).not.toThrow()
  })

  test("an unnegotiable Accept falls back instead of failing a served response", async () => {
    // Encoding runs AFTER the handler already produced a value, so an Accept the registry cannot
    // negotiate must not turn a successful request into an error - it degrades to the fallback codec.
    const unnegotiable = "application/vnd.nifra.wire+json;v=99"
    expect(() => registry().negotiate(unnegotiable)).toThrow()

    const app = server()
      .use(transportCodecs(registry()))
      .post("/echo", () => ({ hello: "world" }))
    const response = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType, accept: unnegotiable },
        body: rich.encode({ hello: "world" }),
      }),
    )
    expect(response.status).toBe(200)
    // Served, and served as the fallback media type rather than the impossible one.
    expect(response.headers.get("content-type")).toBe(plainJsonCodec.mediaType)
  })

  test("an unknown content-type passes through untouched, it is not this lane's request", async () => {
    const response = await echo().fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": "text/csv" },
        body: "a,b\n1,2",
      }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  test("an installed codec leaves a bodyless synchronous response synchronous", async () => {
    const app = server()
      .use(transportCodecs(registry()))
      .get("/health", () => ({ ok: true }))
    const response = app.fetch(new Request("http://test/health"))
    expect(response).toBeInstanceOf(Response)
    expect(await (await response).json()).toEqual({ ok: true })
  })

  test("plain JSON keeps its native fast path", async () => {
    // The lane deliberately does not intercept v1 application/json - the kernel already handles it,
    // and re-wrapping it would cost a clone and a re-encode per request for nothing.
    const response = await echo().fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hello: "world" }),
      }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  test("a body the codec cannot decode is a 400, not a handler invocation", async () => {
    let reached = false
    const app = server()
      .use(transportCodecs(registry()))
      .post("/echo", () => {
        reached = true
        return { ok: true }
      })
    const response = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType },
        body: "{not valid",
      }),
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: "invalid_transport_payload" })
    // Fail CLOSED: an undecodable payload never becomes handler input.
    expect(reached).toBe(false)
  })

  test("a payload over the cap is a 413, not a truncated decode", async () => {
    const app = server()
      .use(transportCodecs(registry(), { maxBytes: 8 }))
      .post("/echo", () => ({ ok: true }))
    const response = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType },
        body: rich.encode({ long: "x".repeat(256) }),
      }),
    )
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: "payload_too_large" })
  })

  test("a length-less body over the cap is a 413, not a wait on an unread copy", async () => {
    const app = server()
      .use(transportCodecs(registry(), { maxBytes: 1024 }))
      .post("/echo", () => ({ ok: true }))
    const response = await within(
      2000,
      app.fetch(overCapPost("http://test/echo", { "content-type": rich.mediaType })),
    )
    expect(response === "no response" ? response : response.status).toBe(413)
  })

  // A codec that keeps references decodes a graph, while everything after it walks a tree.
  const cyclic = '{"r":{"$w":"ref","i":0},"n":[{"$w":"obj","v":{"self":{"$w":"ref","i":0}}}]}'
  const amplified = JSON.stringify({
    r: { $w: "ref", i: 0 },
    n: Array.from({ length: 41 }, (_, i) =>
      i === 40
        ? { $w: "obj", v: { leaf: 1 } }
        : {
            $w: "arr",
            v: [
              { $w: "ref", i: i + 1 },
              { $w: "ref", i: i + 1 },
            ],
          },
    ),
  })

  test("a cyclic or reference-amplified body is a 400, never handler input", async () => {
    let reached = false
    const app = server()
      .use(transportCodecs(registry()))
      .post("/echo", () => {
        reached = true
        return { ok: true }
      })
    for (const body of [cyclic, amplified]) {
      const response = await app.fetch(
        new Request("http://test/echo", {
          method: "POST",
          headers: { "content-type": rich.mediaType },
          body,
        }),
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: "invalid_transport_payload" })
    }
    expect(reached).toBe(false)
  })

  test("a decoded RegExp is a 400 unless the lane accepts patterns", async () => {
    const anyBody = {
      "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
    } as const
    const seen: unknown[] = []
    const post = (accept: boolean) =>
      server()
        .use(transportCodecs(registry(), { acceptRegExp: accept }))
        .post("/echo", { body: anyBody }, (c) => {
          seen.push(c.body)
          return { ok: true }
        })
        .fetch(
          new Request("http://test/echo", {
            method: "POST",
            headers: { "content-type": rich.mediaType, accept: "application/json" },
            body: rich.encode({ filter: [/^a+$/] }),
          }),
        )
    const refused = await post(false)
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: "invalid_transport_payload" })
    expect(seen).toEqual([])
    expect((await post(true)).status).toBe(200)
    expect(seen).toEqual([{ filter: [/^a+$/] }])
  })

  test("a shared reference within the bound still decodes", async () => {
    const anyBody = {
      "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
    } as const
    const app = server()
      .use(transportCodecs(registry()))
      .post("/echo", { body: anyBody }, (c) => c.body)
    const shared = { id: 1 }
    const response = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType, accept: "application/json" },
        body: rich.encode({ a: shared, b: [shared, shared] }),
      }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ a: { id: 1 }, b: [{ id: 1 }, { id: 1 }] })
  })

  test("a route without a body schema reads the payload as sent, not a stand-in", async () => {
    const anyBody = {
      "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
    } as const
    const app = server()
      .use(transportCodecs(registry()))
      .post("/raw", async (c) => ({
        type: c.req.headers.get("content-type"),
        text: await c.req.text(),
      }))
      .post("/decoded", { body: anyBody }, (c) => c.body)
    const payload = rich.encode({ amount: 10, when: new Date(0) })
    const send = (path: string) =>
      app.fetch(
        new Request(`http://test${path}`, {
          method: "POST",
          headers: { "content-type": rich.mediaType, accept: "application/json" },
          body: payload,
        }),
      )
    expect(await (await send("/raw")).json()).toEqual({ type: rich.mediaType, text: payload })
    // A schema route still receives the decoded value, its Date included.
    expect(await (await send("/decoded")).json()).toEqual({
      amount: 10,
      when: "1970-01-01T00:00:00.000Z",
    })
  })

  test("the poisoning policy reaches into Map members", async () => {
    const app = server()
      .use(transportCodecs(registry()))
      .post("/echo", () => ({ ok: true }))
    const response = await app.fetch(
      new Request("http://test/echo", {
        method: "POST",
        headers: { "content-type": rich.mediaType },
        body: '{"r":{"$w":"ref","i":0},"n":[{"$w":"map","v":[["k",{"$w":"ref","i":1}]]},{"$w":"obj","v":{"__proto__":{"$w":"ref","i":2}}},{"$w":"obj","v":{"admin":true}}]}',
      }),
    )
    expect(response.status).toBe(400)
  })
})

// The cap is enforced on already-read text for callers that never stream (the typed client's
// in-process branch). A UTF-16 length check bounds the encoded size from above so the common case
// skips re-encoding; only a string within 3x of the cap is measured exactly, and that exact count
// is what decides accept vs reject for multi-byte text.
describe("takeBoundedResidentText", () => {
  test("rejects an oversized declared length and observes a failed cancellation", async () => {
    let cancelled = false
    const body = new ReadableStream({
      cancel() {
        cancelled = true
        throw new Error("cancel failed")
      },
    })
    const response = new Response(body, { headers: { "content-length": "2" } })
    residentBodyText.set(response, "x")

    expect(() => takeBoundedResidentText(response, { maxBytes: 1 })).toThrow(TransportCodecError)
    expect(response.bodyUsed).toBe(true)
    expect(cancelled).toBe(true)
    await Bun.sleep(0) // let any unhandled cancellation rejection reach the test runner
  })
})

describe("readBoundedBytes", () => {
  test("a body refused by its declared length alone is cancelled, not left open", async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(1)),
      // A source whose cancel fails still yields the size refusal, not an unhandled rejection.
      cancel: () => {
        cancelled = true
        throw new Error("source already gone")
      },
    })
    const response = new Response(stream, { headers: { "content-length": "5000" } })
    await expect(readBoundedBytes(response, { maxBytes: 1000 })).rejects.toThrow(
      "transport payload exceeds maxBytes",
    )
    await Bun.sleep(0)
    expect(cancelled).toBe(true)
  })

  test("an oversized stream whose cancel rejects still fails with the bound", async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(600)),
      cancel: () => {
        cancelled = true
        throw new Error("cancel failed")
      },
    })
    await expect(readBoundedBytes(new Response(stream), { maxBytes: 1000 })).rejects.toThrow(
      "transport payload exceeds maxBytes",
    )
    await Bun.sleep(0)
    expect(cancelled).toBe(true)
  })
})

describe("assertTransportTextBounded", () => {
  test("accepts without measuring when the length bound already proves it fits", () => {
    expect(() => assertTransportTextBounded("x".repeat(10), { maxBytes: 1000 })).not.toThrow()
  })

  test("accepts ASCII that only the exact byte count can clear", () => {
    // 100 chars: length * 3 = 300 > 120, so the fast accept cannot decide - but 100 bytes fit.
    expect(() => assertTransportTextBounded("x".repeat(100), { maxBytes: 120 })).not.toThrow()
  })

  test("rejects multi-byte text whose exact byte count exceeds the cap", () => {
    // Each euro sign is 3 UTF-8 bytes, so 50 chars is 150 bytes against a 120-byte cap.
    expect(() => assertTransportTextBounded("€".repeat(50), { maxBytes: 120 })).toThrow(
      TransportCodecError,
    )
  })

  test("rejects with the same error the streaming reader raises", () => {
    expect(() => assertTransportTextBounded("x".repeat(100), { maxBytes: 10 })).toThrow(
      /exceeds maxBytes/,
    )
  })
})

describe("Accept negotiation and Vary", () => {
  const rich = richWireCodec()
  const registry = () => createTransportCodecRegistry([plainJsonCodec, rich])

  test("picks the highest q, not the first listed", () => {
    // Listing order and preference order differ here, so a negotiator that ignored q would return
    // the plain codec and silently downgrade every response.
    const accept = `${plainJsonCodec.mediaType};q=0.3, ${rich.mediaType};q=0.9`
    expect(registry().negotiate(accept)).toBe(rich)
  })

  test("ignores q=0 and out-of-range q values", () => {
    // q=0 means "not acceptable"; anything above 1 is malformed. Neither may win a negotiation.
    const accept = `${rich.mediaType};q=0, ${plainJsonCodec.mediaType};q=0.4`
    expect(registry().negotiate(accept)).toBe(plainJsonCodec)
  })

  test("appends accept to an existing Vary instead of replacing it", () => {
    const res = encodeTransportResponse({ ok: true }, plainJsonCodec, {
      headers: { vary: "Accept-Encoding" },
    })
    const vary = res.headers.get("vary") ?? ""
    expect(vary.toLowerCase()).toContain("accept-encoding")
    expect(vary.toLowerCase()).toContain("accept")
  })

  test("does not duplicate accept when Vary already carries it", () => {
    const res = encodeTransportResponse({ ok: true }, plainJsonCodec, {
      headers: { vary: "accept" },
    })
    const tokens = (res.headers.get("vary") ?? "")
      .toLowerCase()
      .split(",")
      .filter((token) => token.trim() === "accept")
    expect(tokens).toHaveLength(1)
  })
})
