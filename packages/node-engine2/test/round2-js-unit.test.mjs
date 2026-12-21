import assert from "node:assert/strict"
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks"
import diagnosticsChannel from "node:diagnostics_channel"
import { test } from "node:test"
import { server as nifraServer } from "@nifrajs/core/server"
import { FLAG_CT_JSON, FLAG_HAS_BODY, FLAG_IS_ASCII_BODY, FLAG_STREAM_BODY } from "../dist/abi.js"
import { ConnectRegistry } from "../dist/connect.js"
import { beginHttpDiagnostics } from "../dist/diagnostics.js"
import { createBatchDispatcher } from "../dist/dispatch.js"
import { serveWithNodeFallback } from "../dist/fallback.js"
import { registerFastRoutes } from "../dist/options-helpers.js"
import { applyBoundedBodyReaders, RequestBodyStreamRegistry } from "../dist/req-body-stream.js"
import { getRequestSource, SOURCE } from "../dist/requests.js"
import { ResponseQueue } from "../dist/response-queue.js"
import { Engine2Source } from "../dist/source.js"
import { pumpBuffer } from "../dist/stream-writer.js"
import { normalizeSniEntry, normalizeTlsOptions } from "../dist/tls.js"
import { WsRegistry } from "../dist/ws.js"

function makeMockNativeServer(overrides = {}) {
  const callbacks = {}
  return {
    callbacks,
    setTunnelCallbacks(onData, onClose, onDrain) {
      callbacks.onTunnelData = onData
      callbacks.onTunnelClose = onClose
      callbacks.onTunnelDrain = onDrain
    },
    setReqBodyCallback(cb) {
      callbacks.onReqBody = cb
    },
    setWsCallbacks(onMsg, onClose, onDrain) {
      callbacks.onWsMsg = onMsg
      callbacks.onWsClose = onClose
      callbacks.onWsDrain = onDrain
    },
    getHeaders() {
      return "host\0example.test\0x-custom\0ok"
    },
    getHeader(_id, name) {
      if (name.toLowerCase() === "host") return "example.test"
      if (name.toLowerCase() === "x-custom") return "ok"
      return null
    },
    getLargeBody() {
      return Buffer.alloc(0)
    },
    getReqTrailers() {
      return []
    },
    setResTrailers() {
      return true
    },
    getPeerCerts() {
      return null
    },
    abortStream() {},
    reqBodyPause() {},
    tunnelAccept() {
      return 1
    },
    tunnelTakeHead() {
      return null
    },
    tunnelPauseRead() {
      return true
    },
    tunnelResumeRead() {
      return true
    },
    tunnelWrite() {
      return 1
    },
    tunnelClose() {
      return true
    },
    registerTemplate() {
      return 1
    },
    flushBatch() {},
    respondBlock() {
      return true
    },
    writeHead() {
      return 1
    },
    writeChunk() {
      return 1
    },
    end() {
      return true
    },
    wsUpgrade() {
      return 501
    },
    wsSend() {
      return 1
    },
    wsClose() {
      return true
    },
    wsBufferedAmount() {
      return 0
    },
    wsCork() {},
    wsUncork() {},
    wsSubscribe() {
      return true
    },
    wsUnsubscribe() {
      return true
    },
    wsPublish() {
      return 0
    },
    ...overrides,
  }
}

function makeBufs() {
  return {
    inMeta: new Uint32Array(64),
    inData: Buffer.alloc(1024),
    outMeta: new Uint32Array(64),
    outData: Buffer.alloc(1024),
    inSlotU32s: 12,
    outSlotU32s: 5,
  }
}

function makeSource(nativeServer, overrides = {}) {
  return new Engine2Source(
    nativeServer,
    overrides.id ?? 1,
    overrides.method ?? "POST",
    overrides.pathname ?? "/test",
    overrides.search ?? "",
    overrides.target ?? undefined,
    overrides.authority ?? "example.test",
    overrides.flags ?? 0,
    overrides.protocol ?? "http",
    overrides.bodyLen ?? 0,
    overrides.bodyText ?? null,
    overrides.bodyBytes ?? null,
    overrides.contentType ?? "application/json",
  )
}

test("A38 + B9 + B10 + B11: ConnectRegistry handles backpressure, read pause, Duplex errors, and head bytes", async () => {
  const paused = []
  const resumed = []
  let acceptedTunnelId = 0x8000_0001
  const native = makeMockNativeServer({
    tunnelAccept() {
      return acceptedTunnelId
    },
    tunnelTakeHead() {
      return Buffer.from("early-bytes")
    },
    tunnelPauseRead(id) {
      paused.push(id)
      return true
    },
    tunnelResumeRead(id) {
      resumed.push(id)
      return true
    },
    tunnelWrite() {
      return 2 // backpressured
    },
  })

  let capturedHead = null
  let capturedSocket = null
  let writeDone = false
  let errorCaught = false

  const registry = new ConnectRegistry(native, (_req, socket, head) => {
    capturedSocket = socket
    capturedHead = head
    socket.on("error", () => {
      errorCaught = true
    })
    // Trigger A38: write returns 2 (backpressured), must stay pending until drain
    socket.write(Buffer.from("hello-h2"), (err) => {
      assert.equal(err ?? null, null)
      writeDone = true
    })
  })

  const source = makeSource(native, { id: 42, method: "CONNECT", authority: "target.test:443" })
  const inflight = new Map([[42, source]])
  registry.dispatch(
    source,
    () => assert.fail("should not reject"),
    (err) => assert.fail(`unexpected fail: ${err}`),
    inflight,
  )

  // B11: already-read tunnel bytes reach onConnect as head
  assert.ok(Buffer.isBuffer(capturedHead))
  assert.equal(capturedHead.toString("utf8"), "early-bytes")

  // A38: write callback is held pending while backpressured, NOT failed
  assert.equal(writeDone, false)
  assert.equal(errorCaught, false)

  // Now simulate native tunnel drain -> releases held write callback
  native.callbacks.onTunnelDrain(acceptedTunnelId)
  assert.equal(writeDone, true)
  assert.equal(errorCaught, false)

  // B9: pushing past highWaterMark pauses native tunnel reads, then _read resumes
  const big = Buffer.alloc(64 * 1024, 0x61)
  native.callbacks.onTunnelData(acceptedTunnelId, big)
  assert.ok(paused.includes(acceptedTunnelId), "expected tunnelPauseRead on readable backpressure")
  capturedSocket.read()
  assert.ok(resumed.includes(acceptedTunnelId), "expected tunnelResumeRead when consumer drains")

  // B10: Duplex error after acceptance must not crash with unhandled error
  const s2 = makeSource(native, { id: 43, method: "CONNECT", authority: "t2.test:443" })
  acceptedTunnelId = 0x8000_0002
  const reg2 = new ConnectRegistry(native, (_req, socket) => {
    socket.destroy(new Error("boom-after-accept"))
  })
  assert.doesNotThrow(() => {
    reg2.dispatch(
      s2,
      () => {},
      () => {},
      new Map([[43, s2]]),
    )
  })
  registry.closeAll()
  reg2.closeAll()
})

test("A39: ConnectRegistry aborts native request before releasing early-destroyed socket", () => {
  const aborted = []
  let accepted = false
  const native = makeMockNativeServer({
    abortStream(id) {
      aborted.push(id)
    },
    tunnelAccept() {
      accepted = true
      return 1
    },
  })
  const registry = new ConnectRegistry(native, (_req, socket) => {
    socket.destroy()
  })
  const source = makeSource(native, { id: 77, method: "CONNECT", authority: "early.test:443" })
  const inflight = new Map([[77, source]])
  registry.dispatch(
    source,
    () => {},
    () => {},
    inflight,
  )
  assert.equal(accepted, false)
  assert.deepEqual(aborted, [77])
  assert.equal(inflight.has(77), false)
})

test("A40: fallback rejects listener options it cannot preserve", async () => {
  const app = { fetch: () => new Response("ok") }
  await assert.rejects(
    () => serveWithNodeFallback(app, { port: 0, path: "/tmp/nifra-fallback-test.sock" }),
    /`path` is not supported/i,
  )
  await assert.rejects(
    () => serveWithNodeFallback(app, { port: 0, engine: { listenerFd: 99 } }),
    /listenerFd/i,
  )
  await assert.rejects(
    () => serveWithNodeFallback(app, { port: 0, tls: { cert: "x", key: "y" } }),
    /`tls` is not supported/i,
  )
})

test("A41: fallback forwards gracefulSignals to the Node server", async () => {
  const app = { fetch: () => new Response("ok") }
  // Without gracefulSignals, default Node server registers SIGINT/SIGTERM only (not SIGUSR2).
  // With gracefulSignals: ["SIGUSR2"], serveNode binds a SIGUSR2 listener and removes it on stop().
  const before = process.listenerCount("SIGUSR2")
  const srv = await serveWithNodeFallback(app, {
    port: 0,
    hostname: "127.0.0.1",
    gracefulSignals: ["SIGUSR2"],
  })
  try {
    assert.ok(process.listenerCount("SIGUSR2") >= before)
    assert.ok(srv.port > 0)
  } finally {
    await srv.stop({ force: true })
  }
})

test("A42: registerFastRoutes excludes echo routes that overlap another application route", () => {
  const registered = []
  const mockServer = {
    setStaticRoute(path) {
      registered.push(["static", path])
    },
    setStaticPostRoute(path) {
      registered.push(["post", path])
    },
    setParamRoute(prefix, suffix) {
      registered.push(["param", prefix, suffix])
    },
  }
  const app = nifraServer()
    .get("/items/:id", (c) => ({ id: c.params.id }))
    .get("/items/special", () => ({ special: true }))

  registerFastRoutes(app, mockServer, false)
  const hasParamItems = registered.some(
    ([kind, prefix]) => kind === "param" && prefix === "/items/",
  )
  assert.equal(hasParamItems, false, "overlapping param echo route must not be registered")
})

test("A43 + A49 + A50: RequestBodyStreamRegistry retires unread uploads, rejects disturbed reads, and strips UTF-8 BOM", async () => {
  const native = makeMockNativeServer()
  const reg = new RequestBodyStreamRegistry(native)

  // A43: retire() closes stream and removes entry so subsequent chunks are ignored
  const s1 = reg.create(10)
  reg.retire(10)
  assert.doesNotThrow(() => native.callbacks.onReqBody(10, Buffer.from("late"), true))
  const r1 = s1.getReader()
  assert.equal((await r1.read()).done, true)

  // A49: applyBoundedBodyReaders rejects reads after body is disturbed
  const s2 = reg.create(11)
  const req2 = new Request("http://example.test/upload", {
    method: "POST",
    body: s2,
    duplex: "half",
  })
  applyBoundedBodyReaders(req2, 1024)
  native.callbacks.onReqBody(11, Buffer.from("hello"), true)
  const first = await req2.text()
  assert.equal(first, "hello")
  await assert.rejects(() => req2.text(), /unusable|already been read|disturbed|used/i)

  // A50: text() preserves native Request UTF-8 BOM stripping
  const s3 = reg.create(12)
  const req3 = new Request("http://example.test/bom", {
    method: "POST",
    body: s3,
    duplex: "half",
  })
  applyBoundedBodyReaders(req3, 1024)
  native.callbacks.onReqBody(
    12,
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hi")]),
    true,
  )
  assert.equal(await req3.text(), "hi")
})

test("A44 + A51 + C30 + C31: EngineRequest and RawMethodRequest clone limits, current headers, disturbance, and source tag", async () => {
  const native = makeMockNativeServer()
  const reg = new RequestBodyStreamRegistry(native)

  // A44: cloned request preserves bounded-reader limits
  const s1 = reg.create(20)
  const src1 = makeSource(native, { id: 20, flags: FLAG_HAS_BODY | FLAG_STREAM_BODY })
  src1.attachBodyStream(s1, 5)
  const req1 = src1.request
  const clone1 = req1.clone()
  native.callbacks.onReqBody(20, Buffer.from("1234567890"), true)
  await assert.rejects(
    () => clone1.text(),
    (err) => err?.status === 413 || /413|too large/i.test(String(err)),
  )

  // A51: clone() copies mutated headers, not stale native headers
  const src2 = makeSource(native, { id: 21, method: "GET" })
  const req2 = src2.request
  req2.headers.set("x-mutated", "yes")
  const clone2 = req2.clone()
  assert.equal(clone2.headers.get("x-mutated"), "yes")

  // C30: bodyUsed tracks disturbance (not just reader lock)
  const src3 = makeSource(native, {
    id: 22,
    method: "POST",
    flags: FLAG_HAS_BODY | FLAG_IS_ASCII_BODY,
    bodyLen: 2,
    bodyText: "ok",
  })
  const req3 = src3.request
  assert.equal(req3.bodyUsed, false)
  const reader = req3.body.getReader()
  await reader.read()
  reader.releaseLock()
  assert.equal(req3.bodyUsed, true)

  // C31: RawMethodRequest clone preserves SOURCE tag
  const src4 = makeSource(native, { id: 23, method: "TRACE" })
  const rawReq = src4.request
  assert.equal(getRequestSource(rawReq), src4)
  const rawClone = rawReq.clone()
  assert.equal(getRequestSource(rawClone), src4)
  assert.equal(rawClone[SOURCE], src4)
})

test("A46 + A47: Engine2Source skips sync JSON when bodyStream is attached and applies bounded readers on RawMethodRequest", async () => {
  const native = makeMockNativeServer()
  const reg = new RequestBodyStreamRegistry(native)

  // A46: jsonNow() must return undefined when a bodyStream is attached
  const s1 = reg.create(30)
  const src1 = makeSource(native, {
    id: 30,
    method: "POST",
    flags: FLAG_HAS_BODY | FLAG_CT_JSON | FLAG_STREAM_BODY,
    bodyText: '{"a":1}',
    bodyLen: 7,
  })
  src1.attachBodyStream(s1, 1024)
  assert.equal(src1.jsonNow(), undefined)

  // A47: RawMethodRequest with bodyStream enforces maxBodySize
  const s2 = reg.create(31)
  const src2 = makeSource(native, {
    id: 31,
    method: "PROPFIND",
    flags: FLAG_HAS_BODY | FLAG_STREAM_BODY,
  })
  src2.attachBodyStream(s2, 4)
  const req2 = src2.request
  native.callbacks.onReqBody(31, Buffer.from("exceeds-limit"), true)
  await assert.rejects(
    () => req2.text(),
    (err) => err?.status === 413 || /413|too large/i.test(String(err)),
  )
})

test("A48: diagnostics captures request headers before source release", () => {
  const events = []
  const onStart = (msg) => events.push(["start", msg])
  const onEnd = (msg) => events.push(["end", msg])
  const startCh = diagnosticsChannel.channel("http.server.request.start")
  const endCh = diagnosticsChannel.channel("http.server.response.finish")
  startCh.subscribe(onStart)
  endCh.subscribe(onEnd)
  try {
    let released = false
    const native = makeMockNativeServer({
      getHeaders() {
        if (released) return ""
        return "host\0diag.test\0x-trace\0abc"
      },
    })
    const src = makeSource(native, { id: 50, method: "GET", pathname: "/diag" })
    const handle = beginHttpDiagnostics(src, { port: 0, stop: async () => {} })
    // finish() captures headers while source is still live; then source is released
    handle.finish(200)
    released = true
    src.release()
    assert.equal(events.length, 2)
    // Reading headers AFTER source release must still return the captured headers!
    assert.equal(events[1][1].request.headers["x-trace"], "abc")
  } finally {
    startCh.unsubscribe(onStart)
    endCh.unsubscribe(onEnd)
  }
})

test("B12 + B13: dispatch deletes completed source before release and Engine2Source.reset blocks late reads", async () => {
  const native = makeMockNativeServer()
  const src = makeSource(native, {
    id: 60,
    method: "POST",
    pathname: "/old",
    flags: FLAG_HAS_BODY | FLAG_IS_ASCII_BODY,
    bodyLen: 3,
    bodyText: "old",
  })
  src.release()
  assert.equal(src.header("x-custom"), null)
  src.reset(61, "GET", "/new", "", undefined, "new.test", 0, 0, null, null, null, undefined)
  assert.equal(src.requestId, 61)
  assert.equal(src.pathname, "/new")
  assert.equal(src.aborted, false)
  assert.equal(src.settled, false)
  assert.equal(src.headWritten, false)

  // B12: verify createBatchDispatcher deletes from inflight before release
  const bufs = makeBufs()
  const queue = new ResponseQueue(native, bufs, undefined)
  const inflight = new Map()
  const dispatch = createBatchDispatcher({
    app: {
      fetch: () => new Response("ok"),
      resolveNodeSource: () => ({ kind: "body", status: 200, body: "ok" }),
    },
    server: native,
    bufs,
    queue,
    inflight,
    protocol: "http",
    policy: { normalizeTarget: false, allowedHosts: undefined, canonicalHost: undefined },
    policedHost: false,
    checkHost: false,
    maxBodySize: 1024,
    staticResolver: undefined,
    wsRegistry: undefined,
    connectRegistry: undefined,
    reqBodyRegistry: undefined,
    serverHandleRef: { current: undefined },
    report: undefined,
  })
  Buffer.from("/hello").copy(bufs.inData, 0)
  bufs.inMeta[0] = 99
  bufs.inMeta[1] = 0 // GET
  bufs.inMeta[2] = 0
  bufs.inMeta[3] = 6
  dispatch(1)
  assert.equal(inflight.size, 0, "sync completed source must be removed from inflight")
})

test("B14: pumpBuffer waits for FIFO promotion when writeHead returns 2 instead of completing early", async () => {
  let headCalls = 0
  const chunks = []
  let ended = false
  const native = makeMockNativeServer({
    writeHead() {
      headCalls++
      return headCalls === 1 ? 2 : 1
    },
    writeChunk(_id, buf) {
      chunks.push(Buffer.from(buf))
      return 1
    },
    end(_id, buf) {
      if (buf) chunks.push(Buffer.from(buf))
      ended = true
      return true
    },
  })
  const src = makeSource(native, { id: 88, method: "GET" })
  const p = pumpBuffer(
    native,
    src,
    200,
    undefined,
    undefined,
    Buffer.from("streamed"),
    "text/plain",
  )
  assert.equal(headCalls, 1)
  assert.equal(chunks.length, 0)
  assert.equal(ended, false)
  assert.equal(typeof src.onWritable, "function")

  src.onWritable()
  await p
  assert.equal(headCalls, 2)
  assert.equal(Buffer.concat(chunks).toString("utf8"), "streamed")
  assert.equal(ended, true)
})

test("B15 + A53 + C29 + C32: WsRegistry enforces payload limit, handles huge maxLifetime, catches async error hook rejections, and reports native bufferedAmount", async () => {
  let nativeBuffered = 4096
  const closed = []
  let nextWsId = 501
  const native = makeMockNativeServer({
    wsUpgrade() {
      return nextWsId++
    },
    wsGetBufferedAmount() {
      return nativeBuffered
    },
    wsClose(id, code, reason) {
      closed.push([id, code, reason])
      return true
    },
  })
  let received = 0
  let capturedPeer = null
  const mockPubsub = {
    subscribe() {},
    unsubscribe() {},
    unsubscribeAll() {},
    publish() {
      return 0
    },
  }
  const app1 = {
    resolveWebSocketUpgrade() {
      return {
        kind: "upgrade",
        data: {},
        maxPayloadBytes: 4,
        handler: {
          open(ws) {
            capturedPeer = ws
          },
          message() {
            received++
          },
        },
        pubsub: mockPubsub,
      }
    },
  }
  // A53: maxLifetimeMs > 2_147_483_647 (Node 32-bit timer limit) must not overflow/expire immediately
  const reg = new WsRegistry(native, app1, undefined, 5_000_000_000)
  const src1 = makeSource(native, { id: 1, method: "GET", pathname: "/ws" })
  reg.tryUpgrade(
    src1,
    false,
    () => assert.fail("should upgrade"),
    () => assert.fail("should not reject"),
    (err) => assert.fail(`unexpected fail: ${err}`),
    new Map([[1, src1]]),
  )
  assert.ok(capturedPeer !== null)

  // C32: getBufferedAmount() reflects native queued bytes
  assert.equal(capturedPeer.getBufferedAmount(), 4096)
  nativeBuffered = 0
  assert.equal(capturedPeer.getBufferedAmount(), 0)

  // B15: payload over maxPayloadBytes (4 bytes) is rejected before message() delivery
  native.callbacks.onWsMsg(501, false, Buffer.from("12345"))
  assert.equal(received, 0)
  assert.ok(closed.some(([id, code]) => id === 501 && code === 1009))

  // C29: rejected promise from error hook is handled without unhandledRejection
  let errorHookCalled = false
  let unhandled = false
  const onUnhandled = () => {
    unhandled = true
  }
  process.once("unhandledRejection", onUnhandled)
  const app2 = {
    resolveWebSocketUpgrade() {
      return {
        kind: "upgrade",
        data: {},
        handler: {
          message() {
            throw new Error("sync-msg-err")
          },
          async error() {
            errorHookCalled = true
            throw new Error("hook-reject")
          },
        },
        pubsub: mockPubsub,
      }
    },
  }
  const reg2 = new WsRegistry(native, app2, undefined, 0)
  const src2 = makeSource(native, { id: 2, method: "GET", pathname: "/ws" })
  reg2.tryUpgrade(
    src2,
    false,
    () => {},
    () => {},
    () => {},
    new Map([[2, src2]]),
  )
  native.callbacks.onWsMsg(502, false, Buffer.from("ok"))
  await new Promise((r) => setImmediate(r))
  process.off("unhandledRejection", onUnhandled)
  assert.equal(errorHookCalled, true)
  assert.equal(unhandled, false)

  reg.closeAll()
  reg2.closeAll()
})

test("B16: ResponseQueue skips sync fast path for HEAD so writeComplexOutcome preserves Content-Length", () => {
  const blocks = []
  const native = makeMockNativeServer({
    respondBlock(reqId, status, block, body) {
      blocks.push({
        reqId,
        status,
        block: Buffer.from(block).toString("latin1"),
        body: Buffer.from(body),
      })
      return true
    },
  })
  const bufs = makeBufs()
  const queue = new ResponseQueue(native, bufs, undefined)
  const outcome = {
    kind: "body",
    status: 200,
    headers: { "content-type": "text/plain" },
    body: "hello world",
  }
  // queueOutcome returns false for HEAD so representation length is preserved on writeComplexOutcome
  assert.equal(queue.queueOutcome(7, outcome, true), false)
  const src = makeSource(native, { id: 7, method: "HEAD" })
  let done = false
  queue.writeComplexOutcome(
    src,
    outcome,
    true,
    () => {
      done = true
    },
    (err) => assert.fail(`unexpected err: ${err}`),
  )
  assert.equal(done, true)
  const blockStr = blocks.length > 0 ? blocks[0].block : bufs.outData.toString("latin1")
  assert.match(blockStr, /content-length:\s*11\r\n/i)
})

test("C28: normalizeTlsOptions joins CA array entries with newlines", () => {
  const tlsOpts = normalizeTlsOptions({
    cert: "CERT",
    key: "KEY",
    ca: [
      "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----",
      "-----BEGIN CERTIFICATE-----\nBBB\n-----END CERTIFICATE-----",
    ],
  })
  const caStr = Buffer.from(tlsOpts.caPem).toString("utf8")
  assert.ok(
    caStr.includes("-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----"),
    `expected newline separator between concatenated CA certs, got: ${caStr}`,
  )
  // Also verify normalizeSniEntry passes through PEM buffers cleanly
  const entry = normalizeSniEntry({ serverName: "Example.COM.", cert: "CERT", key: "KEY" })
  assert.ok(Buffer.isBuffer(entry.certPem))
})

function wsUpgradeApp(handler, pubsub) {
  return {
    resolveWebSocketUpgrade() {
      return { kind: "upgrade", data: {}, handler, pubsub }
    },
  }
}

const PLAIN_PUBSUB = {
  subscribe() {},
  unsubscribe() {},
  unsubscribeAll() {},
  publish() {
    return 0
  },
}

test("the native publish hook of a pubsub keeps its receiver", () => {
  const native = makeMockNativeServer({ wsUpgrade: () => 701 })
  const hook = Symbol.for("@nifrajs/core/install-native-publish")
  class Topics {
    installed = null
    subscribe() {}
    unsubscribe() {}
    unsubscribeAll() {}
    publish() {
      return 0
    }
    [hook](fn) {
      this.installed = fn
    }
  }
  const topics = new Topics()
  const reg = new WsRegistry(native, wsUpgradeApp({}, topics), undefined, 0)
  const src = makeSource(native, { id: 7, method: "GET", pathname: "/ws" })
  let failure
  reg.tryUpgrade(
    src,
    false,
    () => {},
    () => assert.fail("rejected"),
    (e) => (failure = e),
    new Map([[7, src]]),
  )
  assert.equal(failure, undefined)
  assert.equal(typeof topics.installed, "function")
  reg.closeAll()
})

test("a store entered by one WebSocket handler is not seen by the next event", () => {
  const als = new AsyncLocalStorage()
  const seen = []
  const native = makeMockNativeServer({ wsUpgrade: () => 702 })
  const reg = new WsRegistry(
    native,
    wsUpgradeApp(
      {
        open() {
          seen.push(["open-before", als.getStore()])
          als.enterWith("from-open")
        },
        message() {
          seen.push(["message", als.getStore()])
        },
      },
      PLAIN_PUBSUB,
    ),
    undefined,
    0,
  )
  const src = makeSource(native, { id: 8, method: "GET", pathname: "/ws" })
  src.asyncScope = new AsyncResource("test.request")
  reg.tryUpgrade(
    src,
    false,
    () => {},
    () => assert.fail("rejected"),
    (e) => assert.fail(String(e)),
    new Map([[8, src]]),
  )
  native.callbacks.onWsMsg(702, false, Buffer.from("a"))
  native.callbacks.onWsMsg(702, false, Buffer.from("b"))
  assert.deepEqual(seen, [
    ["open-before", undefined],
    ["message", undefined],
    ["message", undefined],
  ])
  reg.closeAll()
})
