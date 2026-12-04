import { describe, expect, test } from "bun:test"
import { server } from "@nifrajs/core"
import type { NifraSpan } from "../src/index.ts"
import { createObservationLifecycle, otlpExporter, tracing } from "../src/index.ts"

function span(overrides: Partial<NifraSpan> = {}): NifraSpan {
  return {
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    sampled: true,
    name: "GET /orders",
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_000_025,
    durationMs: 25,
    status: "ok",
    attributes: { "http.response.status_code": 200, "http.request.method": "GET", cached: true },
    ...overrides,
  }
}

/** A fetch stub that records each POST body. */
function recordingFetch() {
  const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = []
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: JSON.parse(String(init.body)),
      headers: init.headers as Record<string, string>,
    })
    return { ok: true, status: 200 }
  }
  return { calls, fetch }
}

describe("otlpExporter", () => {
  const invalidBatchNumbers = [
    ["zero", 0],
    ["negative", -1],
    ["non-integer", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ] as const
  const batchOptions = ["maxBatch", "maxQueue", "flushIntervalMs"] as const

  test("rejects a timeoutMs that is not a positive safe integer", () => {
    expect(() => otlpExporter({ url: "http://c", timeoutMs: 0 })).toThrow(
      "otlpExporter: timeoutMs must be a positive safe integer",
    )
  })

  for (const option of batchOptions) {
    for (const [category, value] of invalidBatchNumbers) {
      test(`rejects ${category} batch.${option}`, () => {
        expect(() =>
          otlpExporter({
            url: "http://c",
            batch: { [option]: value },
          }),
        ).toThrow(`otlpExporter: batch.${option} must be a positive safe integer`)
      })
    }
  }

  test("maps a span onto the OTLP/JSON resourceSpans shape", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({
      url: "http://c/v1/traces",
      serviceName: "orders-api",
      headers: { authorization: "Bearer t" },
      fetch,
    })
    exp.onEnd(span())
    await exp.flush()

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("http://c/v1/traces")
    expect(calls[0]?.headers).toMatchObject({ authorization: "Bearer t" })
    const rs = (calls[0]?.body as { resourceSpans: unknown[] }).resourceSpans[0] as {
      resource: { attributes: Array<{ key: string; value: { stringValue: string } }> }
      scopeSpans: Array<{ spans: Array<Record<string, unknown>> }>
    }
    expect(rs.resource.attributes).toContainEqual({
      key: "service.name",
      value: { stringValue: "orders-api" },
    })
    const otlp = rs.scopeSpans[0]?.spans[0] as Record<string, unknown>
    expect(otlp.traceId).toBe("0af7651916cd43dd8448eb211c80319c")
    expect(otlp.spanId).toBe("b7ad6b7169203331")
    expect(otlp.kind).toBe(2)
    expect(otlp.startTimeUnixNano).toBe("1700000000000000000")
    expect(otlp.endTimeUnixNano).toBe("1700000000025000000")
    expect(otlp.status).toEqual({ code: 1 })
  })

  test("encodes attribute value types (int as string, bool, string)", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", fetch })
    exp.onEnd(span())
    await exp.flush()
    const attrs = (
      (
        calls[0]?.body as {
          resourceSpans: [{ scopeSpans: [{ spans: [Record<string, unknown>] }] }]
        }
      ).resourceSpans[0].scopeSpans[0].spans[0].attributes as Array<{
        key: string
        value: Record<string, unknown>
      }>
    ).reduce<Record<string, unknown>>((acc, kv) => {
      acc[kv.key] = kv.value
      return acc
    }, {})
    expect(attrs["http.response.status_code"]).toEqual({ intValue: "200" })
    expect(attrs["http.request.method"]).toEqual({ stringValue: "GET" })
    expect(attrs.cached).toEqual({ boolValue: true })
  })

  test("error status maps to code 2", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", fetch })
    exp.onEnd(span({ status: "error" }))
    await exp.flush()
    const otlp = (
      calls[0]?.body as { resourceSpans: [{ scopeSpans: [{ spans: [{ status: unknown }] }] }] }
    ).resourceSpans[0].scopeSpans[0].spans[0]
    expect(otlp.status).toEqual({ code: 2 })
  })

  test("maps each span kind onto its OTLP enum, and an absent or unknown kind onto SERVER", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", fetch })
    const kinds = ["internal", "server", "client", "producer", "consumer"] as const
    for (const kind of kinds) exp.onEnd(span({ kind }))
    exp.onEnd(span())
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a kind outside SpanKind on purpose, as caller data can carry one, to show it exports as SERVER.
    exp.onEnd(span({ kind: "toString" as never }))
    await exp.flush()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the body is the OTLP/JSON this exporter just posted, and these are the fields it always writes.
    const body = calls[0]?.body as {
      resourceSpans: [{ scopeSpans: [{ spans: Array<{ kind: number }> }] }]
    }
    const spans = body.resourceSpans[0].scopeSpans[0].spans
    expect(spans.map((s) => s.kind)).toEqual([1, 2, 3, 4, 5, 2, 2])
  })

  test("tracing() request spans are server spans and effect spans are internal", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", fetch })
    const lifecycle = createObservationLifecycle({ adapters: [exp] })
    lifecycle.start({ name: "work", kind: "producer" }).end()
    const app = server()
      .use(tracing({ exporter: exp }))
      .get("/ping", () => ({ ok: true }))
    await app.fetch(new Request("http://test/ping"))
    await exp.flush()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the body is the OTLP/JSON this exporter just posted, and these are the fields it always writes.
    const body = calls[0]?.body as {
      resourceSpans: [{ scopeSpans: [{ spans: Array<{ name: string; kind: number }> }] }]
    }
    const spans = body.resourceSpans[0].scopeSpans[0].spans
    expect(spans.map((s) => [s.name, s.kind])).toEqual([
      ["work", 4],
      ["GET /ping", 2],
    ])
  })

  test("serializes causal span links and their typed attributes", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", fetch })
    exp.onEnd(
      span({
        links: [
          {
            traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
            spanId: "00f067aa0ba902b7",
            attributes: { relationship: "follows_from", attempt: 2, sampled: true },
          },
          { traceId: "11111111111111111111111111111111", spanId: "2222222222222222" },
        ],
      }),
    )
    await exp.flush()

    const links = (
      calls[0]?.body as {
        resourceSpans: [{ scopeSpans: [{ spans: [{ links: Array<Record<string, unknown>> }] }] }]
      }
    ).resourceSpans[0].scopeSpans[0].spans[0].links
    expect(links).toEqual([
      {
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
        spanId: "00f067aa0ba902b7",
        attributes: [
          { key: "relationship", value: { stringValue: "follows_from" } },
          { key: "attempt", value: { intValue: "2" } },
          { key: "sampled", value: { boolValue: true } },
        ],
      },
      { traceId: "11111111111111111111111111111111", spanId: "2222222222222222" },
    ])
  })

  test("flushes automatically once maxBatch spans queue", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", batch: { maxBatch: 3 }, fetch })
    exp.onEnd(span())
    exp.onEnd(span())
    expect(calls).toHaveLength(0)
    exp.onEnd(span())
    // maxBatch reached → auto flush (fire and forget); let the microtask settle
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toHaveLength(1)
    expect(
      (calls[0]?.body as { resourceSpans: [{ scopeSpans: [{ spans: unknown[] }] }] })
        .resourceSpans[0].scopeSpans[0].spans,
    ).toHaveLength(3)
  })

  test("a non-2xx response reaches onError but never throws", async () => {
    const errors: unknown[] = []
    const exp = otlpExporter({
      url: "http://c",
      onError: (e) => errors.push(e),
      fetch: async () => ({ ok: false, status: 503 }),
    })
    exp.onEnd(span())
    await exp.flush()
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("503")
  })

  test("a thrown fetch (collector down) is caught and reported", async () => {
    const errors: unknown[] = []
    const exp = otlpExporter({
      url: "http://c",
      onError: (e) => errors.push(e),
      fetch: async () => {
        throw new Error("ECONNREFUSED")
      },
    })
    exp.onEnd(span())
    await exp.flush()
    expect(String(errors[0])).toContain("ECONNREFUSED")
  })

  test("queue overflow drops the oldest span and reports it", async () => {
    const errors: unknown[] = []
    const exp = otlpExporter({
      url: "http://c",
      batch: { maxQueue: 2, maxBatch: 100 },
      onError: (e) => errors.push(e),
      fetch: async () => ({ ok: true, status: 200 }),
    })
    exp.onEnd(span())
    exp.onEnd(span())
    exp.onEnd(span()) // overflow
    expect(errors.map(String).some((e) => e.includes("overflow"))).toBe(true)
  })

  test("one export is in flight at a time and the queue stays bounded behind it", async () => {
    const errors: unknown[] = []
    const releases: Array<() => void> = []
    let started = 0
    const exp = otlpExporter({
      url: "http://c",
      batch: { maxBatch: 1, maxQueue: 1 },
      onError: (e) => errors.push(e),
      fetch: () => {
        started++
        return new Promise((resolve) => releases.push(() => resolve({ ok: true, status: 200 })))
      },
    })
    for (let i = 0; i < 20; i++) exp.onEnd(span())
    expect(started).toBe(1)
    expect(errors.filter((e) => String(e).includes("overflow"))).toHaveLength(18)

    let shut = false
    const shutdown = exp.shutdown().then(() => {
      shut = true
    })
    await Promise.resolve()
    expect(shut).toBe(false)
    releases.shift()?.()
    while (started < 2) await Promise.resolve()
    expect(shut).toBe(false)
    releases.shift()?.()
    await shutdown
    expect(started).toBe(2)
  })

  test("a later overflow drop does not resolve a flush whose batch is still exporting", async () => {
    const releases: Array<() => void> = []
    const exp = otlpExporter({
      url: "http://c",
      batch: { maxBatch: 1, maxQueue: 1 },
      onError: () => {},
      fetch: () =>
        new Promise((resolve) => releases.push(() => resolve({ ok: true, status: 200 }))),
    })
    exp.onEnd(span({ name: "in flight" }))
    let flushed = false
    const flush = exp.flush().then(() => {
      flushed = true
    })
    exp.onEnd(span({ name: "queued" }))
    exp.onEnd(span({ name: "overflow" })) // drops "queued", which the flush never waited for
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(flushed).toBe(false)
    releases.shift()?.()
    await flush
    expect(flushed).toBe(true)
    releases.shift()?.()
    await exp.flush()
  })

  test("an export past timeoutMs is aborted, reported, and lets flush resolve", async () => {
    const errors: unknown[] = []
    let signal: AbortSignal | undefined
    const exp = otlpExporter({
      url: "http://c",
      timeoutMs: 5,
      onError: (e) => errors.push(e),
      fetch: (_url, init) => {
        signal = init.signal ?? undefined
        return new Promise(() => {})
      },
    })
    exp.onEnd(span())
    await exp.flush()
    expect(signal?.aborted).toBe(true)
    expect(String(errors[0])).toContain("otlp_export_timeout")
  })

  test("shutdown flushes the tail", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({ url: "http://c", fetch })
    exp.onEnd(span())
    await exp.shutdown()
    expect(calls).toHaveLength(1)
  })

  test("tracing shuts down the OTLP exporter with the server lifecycle", async () => {
    let exports = 0
    const exp = otlpExporter({
      url: "http://collector/v1/traces",
      batch: { maxBatch: 100 },
      fetch: async () => {
        exports++
        return { ok: true, status: 200 }
      },
    })
    const app = server()
      .use(tracing({ exporter: exp }))
      .get("/ping", () => ({ ok: true }))
    await app.fetch(new Request("http://test/ping"))
    expect(exports).toBe(0)
    let stopped = false
    ;(app as unknown as { bunServer: { pendingRequests: number; stop(): void } }).bunServer = {
      pendingRequests: 0,
      stop() {
        stopped = true
      },
    }
    await app.stop()
    expect(stopped).toBe(true)
    expect(exports).toBe(1)
  })
})

describe("otlpExporter queue and fetch failures", () => {
  type Exported = {
    resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ name: string }> }> }>
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: recordingFetch parses the body the exporter just serialized, which has this shape
  const exported = (body: unknown): Exported => body as Exported
  const spanNames = (calls: ReturnType<typeof recordingFetch>["calls"]): string[] =>
    calls.flatMap(
      (call) => exported(call.body).resourceSpans[0]?.scopeSpans[0]?.spans.map((s) => s.name) ?? [],
    )

  test("a fetch that throws synchronously is reported and leaves no rejection unhandled", async () => {
    const errors: unknown[] = []
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)
    try {
      const exp = otlpExporter({
        url: "http://collector/v1/traces",
        timeoutMs: 1,
        fetch: () => {
          throw new Error("sync boom")
        },
        onError: (error) => errors.push(error),
      })
      exp.onEnd(span())
      await exp.flush()
      // A deadline timer left running would reject after its 1 ms; give it the chance to.
      await Bun.sleep(10)
      expect(errors.map(String)).toEqual(["Error: sync boom"])
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("batches leave the queue in arrival order across many batches", async () => {
    const { calls, fetch } = recordingFetch()
    const exp = otlpExporter({
      url: "http://collector/v1/traces",
      fetch,
      batch: { maxBatch: 3, maxQueue: 1000 },
    })
    for (let i = 0; i < 300; i++) exp.onEnd(span({ name: `s${i}` }))
    await exp.flush()
    expect(spanNames(calls)).toEqual(Array.from({ length: 300 }, (_, i) => `s${i}`))
  })

  test("past the cap the oldest spans are dropped and the newest keep their order", async () => {
    const { calls, fetch } = recordingFetch()
    const errors: unknown[] = []
    const exp = otlpExporter({
      url: "http://collector/v1/traces",
      fetch,
      batch: { maxBatch: 1000, maxQueue: 100 },
      onError: (error) => errors.push(error),
    })
    for (let i = 0; i < 300; i++) exp.onEnd(span({ name: `s${i}` }))
    await exp.flush()
    expect(spanNames(calls)).toEqual(Array.from({ length: 100 }, (_, i) => `s${i + 200}`))
    expect(errors).toHaveLength(200)
  })

  test("a batch that cannot be serialized is reported and flush still settles", async () => {
    const { calls, fetch } = recordingFetch()
    const errors: unknown[] = []
    const exp = otlpExporter({
      url: "http://collector/v1/traces",
      fetch,
      onError: (error) => errors.push(error),
    })
    // BigInt is outside AttributeValue; untyped callers can still pass one.
    exp.onEnd(Object.assign(span(), { attributes: { id: 1n } }))
    await exp.flush()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(TypeError)

    exp.onEnd(span())
    await exp.shutdown()
    expect(calls).toHaveLength(1)
  })
})
