import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import {
  createProxy,
  type NativeProxyTransport,
  type NodeNativeProxyRequest,
  type NodeNativeProxyResponse,
  type ProxyTransport,
} from "../src/index.ts"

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
    [Symbol.for("@nifrajs/proxy/node-native-transport")]: native,
  })
  const proxy = createProxy({ upstream: "http://upstream.test", transport })
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: createProxy defines the mount for a native transport
  const mount = Reflect.get(proxy, Symbol.for("@nifrajs/core/node-native-mount")) as (
    input: NodeNativeProxyRequest,
    response: NodeNativeProxyResponse,
  ) => Promise<unknown>

  await mount(
    { method: "GET", url: "http://edge.test/x", headers: {}, raw: new EventEmitter() },
    response,
  )
  expect(upstreamSignal?.aborted).toBe(true)
  expect(response.listenerCount("close")).toBe(0)
})
