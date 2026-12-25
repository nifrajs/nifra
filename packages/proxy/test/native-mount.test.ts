import { describe, expect, test } from "bun:test"
import { EventEmitter, getEventListeners } from "node:events"
import {
  createProxy,
  type NativeProxyTransport,
  type NativeProxyTransportRequest,
  type NodeNativeProxyRequest,
  type NodeNativeProxyResponse,
  type ProxyTransport,
} from "../src/index.ts"

const NODE_NATIVE_MOUNT = Symbol.for("@nifrajs/core/node-native-mount")
const NODE_NATIVE_TRANSPORT = Symbol.for("@nifrajs/proxy/node-native-transport")
const NODE_STREAM_CLAIM = Symbol.for("nifra.node.stream-claim")

type NativeMountFn = (
  input: NodeNativeProxyRequest,
  response: NodeNativeProxyResponse,
  platform?: { readonly clientIp?: string },
) => Promise<undefined | false>

function getNativeMount(proxy: object): NativeMountFn {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: createProxy defines the mount symbol for native transports
  return Reflect.get(proxy, NODE_NATIVE_MOUNT) as NativeMountFn
}

class MockNativeResponse extends EventEmitter implements NodeNativeProxyResponse {
  destroyed = false
  writableEnded = false
  writable = true
  statusCode: number | undefined
  readonly headers: Record<string, string | readonly string[]> = {}
  readonly chunks: Array<string | Uint8Array> = []
  ended = false

  setHeader(name: string, value: string | readonly string[]) {
    this.headers[name.toLowerCase()] = value
  }

  writeHead(status: number) {
    this.statusCode = status
  }

  end(body?: string | Uint8Array) {
    if (body !== undefined) this.chunks.push(body)
    this.ended = true
    this.writableEnded = true
    queueMicrotask(() => this.emit("finish"))
  }

  destroy() {
    this.destroyed = true
    queueMicrotask(() => this.emit("close"))
    return this
  }
}

function mockNativeResponse(): MockNativeResponse {
  return new MockNativeResponse()
}

describe("proxy native mount and claim forwarding", () => {
  test("a response destroyed before its `close` still aborts the upstream request", async () => {
    const response = Object.assign(new EventEmitter(), {
      destroyed: false,
      setHeader: () => {},
      writeHead: () => {},
      end: () => {},
      destroy: () => {},
    }) satisfies NodeNativeProxyResponse
    let upstreamSignal: AbortSignal | undefined
    const native: NativeProxyTransport = async (_target, request) => {
      upstreamSignal = request.signal
      // Node marks the response destroyed a turn before it emits `close`.
      response.destroyed = true
      return { status: 200, headers: {}, body: {}, dump: async () => {} }
    }
    const transport: ProxyTransport = Object.assign(async () => new Response(), {
      [NODE_NATIVE_TRANSPORT]: native,
    })
    const proxy = createProxy({ upstream: "http://upstream.test", transport })
    const mount = getNativeMount(proxy)

    await mount(
      { method: "GET", url: "http://edge.test/x", headers: {}, raw: new EventEmitter() },
      response,
    )
    expect(upstreamSignal?.aborted).toBe(true)
    expect(response.listenerCount("close")).toBe(0)
  })

  test("pipes native body, strips hop-by-hop/forwarding headers, and applies clientIp/static headers", async () => {
    let seenUrl = ""
    let seenReq: NativeProxyTransportRequest | undefined
    let bodyDestroyed = false
    const native: NativeProxyTransport = async (target, request) => {
      seenUrl = target.toString()
      seenReq = request
      const body = Object.assign(new EventEmitter(), {
        destroyed: false,
        destroy() {
          bodyDestroyed = true
          body.destroyed = true
        },
        pipe(dest: { end(b: string): void }) {
          dest.end("upstream-bytes")
        },
      })
      return {
        status: 201,
        headers: {
          "x-custom": ["a", "b"],
          connection: "x-secret-hop",
          "x-secret-hop": "drop",
          "content-encoding": "gzip",
          "content-length": "14",
        },
        body,
        dump: async () => {},
      }
    }
    const transport: ProxyTransport = Object.assign(async () => new Response(), {
      [NODE_NATIVE_TRANSPORT]: native,
    })
    const proxy = createProxy({
      upstream: "http://upstream.test",
      stripPrefix: "/api",
      forwardClientIp: true,
      trustForwardedFor: true,
      forwardedHost: "edge.example",
      headers: { "x-static": "v1" },
      transport,
    })
    const response = mockNativeResponse()
    await getNativeMount(proxy)(
      {
        method: "POST",
        url: "https://edge.test/api/items?q=1",
        headers: {
          host: "evil.test",
          expect: "100-continue",
          connection: "x-hop-req",
          "x-hop-req": "drop",
          "x-real-ip": "1.1.1.1",
          "x-forwarded-for": "9.9.9.9",
          "x-http-method-override": "DELETE",
          "x-method-override": "DELETE",
          "x-http-method": "DELETE",
          "x-keep": ["1", "2"],
        },
        raw: new EventEmitter(),
      },
      response,
      { clientIp: "10.0.0.5" },
    )

    expect(seenUrl).toBe("http://upstream.test/items?q=1")
    expect(seenReq?.body).not.toBeNull()
    expect(seenReq?.headers).toEqual([
      "x-keep",
      "1",
      "x-keep",
      "2",
      "x-forwarded-for",
      "9.9.9.9, 10.0.0.5",
      "x-forwarded-proto",
      "https",
      "x-forwarded-host",
      "edge.example",
      "x-static",
      "v1",
    ])
    expect(response.statusCode).toBe(201)
    expect(response.headers["x-custom"]).toEqual(["a", "b"])
    expect(response.headers["x-secret-hop"]).toBeUndefined()
    expect(response.headers["content-encoding"]).toBe("gzip")
    expect(response.chunks).toEqual(["upstream-bytes"])
    expect(bodyDestroyed).toBe(true)
  })

  test("handles no-body statuses (204/HEAD), early abort, 502, 504, and pipe errors", async () => {
    let dumped = 0
    const noBodyNative: NativeProxyTransport = async () => ({
      status: 204,
      headers: { "x-ok": "1" },
      body: {},
      dump: async () => {
        dumped += 1
      },
    })
    const noBodyProxy = createProxy({
      upstream: "http://upstream.test",
      transport: Object.assign(async () => new Response(), {
        [NODE_NATIVE_TRANSPORT]: noBodyNative,
      }),
    })
    const res204 = mockNativeResponse()
    await getNativeMount(noBodyProxy)(
      { method: "GET", url: "http://edge.test/", headers: {}, raw: new EventEmitter() },
      res204,
    )
    expect(dumped).toBe(1)
    expect(res204.statusCode).toBe(204)
    expect(res204.ended).toBe(true)

    // Pre-aborted raw request skips calling transport.
    let called = false
    const abortedRaw = Object.assign(new EventEmitter(), { aborted: true })
    const skipProxy = createProxy({
      upstream: "http://upstream.test",
      transport: Object.assign(async () => new Response(), {
        [NODE_NATIVE_TRANSPORT]: async () => {
          called = true
          return { status: 200, headers: {}, body: {}, dump: async () => {} }
        },
      }),
    })
    await getNativeMount(skipProxy)(
      { method: "GET", url: "http://edge.test/", headers: {}, raw: abortedRaw },
      mockNativeResponse(),
    )
    expect(called).toBe(false)

    // Transport error -> 502 bad_gateway
    const errProxy = createProxy({
      upstream: "http://upstream.test",
      transport: Object.assign(async () => new Response(), {
        [NODE_NATIVE_TRANSPORT]: async () => {
          throw new Error("ECONNREFUSED")
        },
      }),
    })
    const res502 = mockNativeResponse()
    await getNativeMount(errProxy)(
      { method: "GET", url: "http://edge.test/", headers: {}, raw: new EventEmitter() },
      res502,
    )
    expect(res502.statusCode).toBe(502)
    expect(res502.chunks[0]).toContain("bad_gateway")

    // Timeout -> 504 gateway_timeout
    const slowNative: NativeProxyTransport = (_t, req) =>
      new Promise((_resolve, reject) => {
        req.signal.addEventListener("abort", () => reject(new Error("aborted")))
      })
    const slowProxy = createProxy({
      upstream: "http://upstream.test",
      timeoutMs: 15,
      transport: Object.assign(async () => new Response(), {
        [NODE_NATIVE_TRANSPORT]: slowNative,
      }),
    })
    const res504 = mockNativeResponse()
    await getNativeMount(slowProxy)(
      { method: "GET", url: "http://edge.test/", headers: {}, raw: new EventEmitter() },
      res504,
    )
    expect(res504.statusCode).toBe(504)
    expect(res504.chunks[0]).toContain("gateway_timeout")

    // pipe() throwing destroys the open response cleanly.
    const pipeFailProxy = createProxy({
      upstream: "http://upstream.test",
      transport: Object.assign(async () => new Response(), {
        [NODE_NATIVE_TRANSPORT]: async () => ({
          status: 200,
          headers: {},
          body: Object.assign(new EventEmitter(), {
            destroyed: false,
            destroy() {},
            pipe() {
              throw new Error("pipe fail")
            },
          }),
          dump: async () => {},
        }),
      }),
    })
    const resPipeFail = mockNativeResponse()
    await getNativeMount(pipeFailProxy)(
      { method: "GET", url: "http://edge.test/", headers: {}, raw: new EventEmitter() },
      resPipeFail,
    )
    expect(resPipeFail.destroyed).toBe(true)
  })

  test("settleTracked forwards NODE_STREAM_CLAIM and releases shared signal on claim close or cancel", async () => {
    const fakeNodeStream = new EventEmitter()
    let claimedCount = 0
    const upstreamBody = new ReadableStream<Uint8Array>({
      start(c) {
        c.error(new Error("stream-fail"))
      },
    })
    Object.defineProperty(upstreamBody, NODE_STREAM_CLAIM, {
      value: {
        claim() {
          claimedCount += 1
          return claimedCount === 1 ? fakeNodeStream : null
        },
      },
    })

    const controller = new AbortController()
    const { signal } = controller
    const proxy = createProxy({
      upstream: "http://upstream.test",
      transport: async () => ({
        status: 200,
        statusText: "OK",
        headers: new Headers(),
        body: upstreamBody,
      }),
    })
    const response = await proxy({
      req: new Request("http://edge.test/stream"),
      signal,
    })
    expect(getEventListeners(signal, "abort")).toHaveLength(1)
    const body = response.body
    expect(body).not.toBeNull()
    if (body === null) throw new Error("expected response body")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test fixture attached NODE_STREAM_CLAIM to the upstream stream and settleTracked forwards it
    const holder = Reflect.get(body, NODE_STREAM_CLAIM) as
      | { claim(): EventEmitter | null }
      | undefined
    expect(holder).toBeDefined()
    expect(holder?.claim()).toBe(fakeNodeStream)
    expect(holder?.claim()).toBeNull()
    fakeNodeStream.emit("close")
    expect(fakeNodeStream.listenerCount("close")).toBe(0)
    expect(getEventListeners(signal, "abort")).toHaveLength(0)
  })
})
