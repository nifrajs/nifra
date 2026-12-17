import { describe, expect, test } from "bun:test"
import {
  CONTEXT_SET,
  getNeverAbortSignal,
  getUnboundedRequestBudget,
  type ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import { status } from "../src/index.ts"
import {
  canUseNodeRequestHooks,
  continueNodeRequest,
  nodeRequestContextOf,
  runWithNodeRequest,
  takeNodeResponseRequest,
  takeResponseRequest,
} from "../src/server/node-request.ts"
import {
  contextlessBareError,
  finishLifecycleContract,
  onRequestFailure,
  readProgramBody,
  runErrorHooks,
  withTimeout,
} from "../src/server/route-lanes.ts"
import type { RunnerHost } from "../src/server/runner-host.ts"
import { server } from "../src/server/server.ts"

const wrapResponse = (r: Response | ResponseResult) => (r instanceof Response ? r : r.toResponse())

const makeSyncSchema = (valid: (v: unknown) => boolean): StandardSchemaV1 => ({
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => (valid(value) ? { value } : { issues: [{ message: "invalid" }] }),
  },
})

const makeAsyncSchema = (valid: (v: unknown) => boolean, rejectWith?: Error): StandardSchemaV1 => ({
  "~standard": {
    version: 1,
    vendor: "test",
    validate: async (value) => {
      if (rejectWith !== undefined) throw rejectWith
      return valid(value) ? { value } : { issues: [{ message: "async-invalid" }] }
    },
  },
})

function makeHost(overrides: Partial<RunnerHost<unknown>> = {}): RunnerHost<unknown> {
  const base = {
    responseSources: new WeakMap(),
    responseRequests: new WeakMap(),
    nodeContexts: new WeakMap(),
    onRequestHooks: [],
    onNodeRequestHooks: [],
    nodeRequestHooksComplete: false,
    onErrorHooks: [],
    decorations: {},
    maxBodyBytes: 1024 * 1024,
    protoPoisoning: "strip" as const,
    formOrigins: undefined,
    defaultOnValidationError: undefined,
    requestTimeoutMs: 0,
    errorLogDetail: "minimal" as const,
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
    },
    ...overrides,
  }
  const erased: unknown = base
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RunnerHost fixture for unit-testing internal lane helpers
  return erased as RunnerHost<unknown>
}

describe("server/node-request coverage", () => {
  test("takeResponseRequest, nodeRequestContextOf, takeNodeResponseRequest, and canUseNodeRequestHooks", () => {
    const host = makeHost({
      onRequestHooks: [() => undefined],
      nodeRequestHooksComplete: true,
    })
    expect(canUseNodeRequestHooks(host)).toBe(true)

    const req1 = new Request("http://localhost/one", { headers: { "x-h": "1" } })
    const req2 = new Request("http://localhost/two", { headers: { "x-h": "2" } })
    const req3 = new Request("http://localhost/three", { headers: { "x-h": "3" } })

    // Untracked without rewrite
    expect(takeResponseRequest(host, req1)).toBe(req1)

    // Untracked with rewrite
    host.responseRequests.set(req1, req2)
    expect(takeResponseRequest(host, req1)).toBe(req2)

    // Tracked without rewrite
    host.responseSources.set(req1, req2)
    expect(takeResponseRequest(host, req1)).toBe(req2)

    // Tracked with rewrite
    host.responseSources.set(req1, req2)
    host.responseRequests.set(req2, req3)
    expect(takeResponseRequest(host, req1)).toBe(req3)

    // nodeRequestContextOf memoizes plain Request and passes through lazy source
    const ctx1 = nodeRequestContextOf(host, req1)
    expect(nodeRequestContextOf(host, req1)).toBe(ctx1)
    expect(ctx1.header("x-h")).toBe("1")

    const lazySource = {
      method: "GET",
      url: "http://localhost/lazy",
      header: (name: string) => (name === "x-lazy" ? "yes" : null),
      request: req1,
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RequestSource stub for nodeRequestContextOf passthrough branch
    expect(nodeRequestContextOf(host, lazySource as never)).toBe(lazySource as never)

    // takeNodeResponseRequest: tracked with rewrite, tracked without rewrite, and untracked
    host.responseSources.set(req1, req2)
    host.responseRequests.set(req2, req3)
    const nr1 = takeNodeResponseRequest(host, req1)
    expect(nr1.url).toBe("http://localhost/three")
    expect(nr1.header("x-h")).toBe("3")

    host.responseSources.set(req1, req2)
    const nr2 = takeNodeResponseRequest(host, req1)
    expect(nr2.url).toBe("http://localhost/two")
    expect(nr2.header("x-h")).toBe("2")

    const nr3 = takeNodeResponseRequest(host, req1)
    expect(nr3).toBe(ctx1)
  })

  test("runWithNodeRequest and continueNodeRequest cover sync/async early return, throw, reject, and timeout", async () => {
    const req = new Request("http://localhost/nr")
    const finalize = (v: unknown) => (v instanceof Response ? v : new Response(JSON.stringify(v)))

    // Sync hook returns early Response
    const hEarly = makeHost({
      onNodeRequestHooks: [() => new Response("early", { status: 201 })],
    })
    const rEarly = await runWithNodeRequest(
      hEarly,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route"),
    )
    expect(rEarly.status).toBe(201)

    // Sync hook throws -> onRequestFailure -> 500
    const hSyncThrow = makeHost({
      onNodeRequestHooks: [
        () => {
          throw new Error("sync-fail")
        },
      ],
    })
    const rSyncThrow = await runWithNodeRequest(
      hSyncThrow,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route"),
    )
    expect(rSyncThrow.status).toBe(500)

    // Async hook rejects -> onRequestFailure
    const hAsyncReject = makeHost({
      onNodeRequestHooks: [async () => Promise.reject(new Error("async-fail"))],
    })
    const rAsyncReject = await runWithNodeRequest(
      hAsyncReject,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route"),
    )
    expect(rAsyncReject.status).toBe(500)

    // Async hook returns undefined -> continueNodeRequest runs 2nd async hook returning early Response
    const hContinue = makeHost({
      onNodeRequestHooks: [
        async () => undefined,
        async () => new Response("second-early", { status: 202 }),
      ],
    })
    const rContinue = await runWithNodeRequest(
      hContinue,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route"),
    )
    expect(rContinue.status).toBe(202)

    // continueNodeRequest when 2nd hook throws
    const hContinueThrow = makeHost({
      onNodeRequestHooks: [
        async () => undefined,
        () => {
          throw new Error("second-throw")
        },
      ],
    })
    const rContinueThrow = await runWithNodeRequest(
      hContinueThrow,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route"),
    )
    expect(rContinueThrow.status).toBe(500)

    // continueNodeRequest when 2nd hook returns undefined -> runs route
    const hContinuePass = makeHost({
      onNodeRequestHooks: [async () => undefined, () => undefined],
    })
    const rContinuePass = await runWithNodeRequest(
      hContinuePass,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route-ok", { status: 200 }),
    )
    expect(await rContinuePass.text()).toBe("route-ok")

    // continueNodeRequest with expired deadline
    const expired = { owner: hContinuePass, at: Date.now() - 10, controller: new AbortController() }
    const rExpired = await continueNodeRequest(
      hContinuePass,
      undefined,
      0,
      nodeRequestContextOf(hContinuePass, req),
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      expired,
      () => new Response("route-ok"),
    )
    expect(rExpired.status).toBe(503)

    // Async hook timeout via requestTimeoutMs
    const hTimeout = makeHost({
      requestTimeoutMs: 10,
      onNodeRequestHooks: [() => new Promise(() => {})],
    })
    const rTimeout = await runWithNodeRequest(
      hTimeout,
      req,
      undefined,
      finalize,
      wrapResponse,
      () => new Response("timeout", { status: 503 }),
      () => new Response("route-ok"),
    )
    expect(rTimeout.status).toBe(503)
  })
})

describe("server/route-lanes coverage", () => {
  test("exercises sync and async validation recovery across body-only, query-only, and generic lifecycle routes", async () => {
    const bodySchema = makeSyncSchema(
      (v) => typeof v === "object" && v !== null && Reflect.get(v, "ok") === true,
    )
    const asyncBodySchema = makeAsyncSchema(
      (v) => typeof v === "object" && v !== null && Reflect.get(v, "ok") === true,
    )
    const asyncQuerySchema = makeAsyncSchema(
      (v) => typeof v === "object" && v !== null && Reflect.get(v, "q") === "good",
    )
    const rejectingQuerySchema = makeAsyncSchema(() => false, new Error("query-reject"))

    const app = server()
      // Body-only with async schema + async recovery (valid & invalid)
      .post(
        "/body-async",
        {
          body: asyncBodySchema,
          onValidationError: async (_issues, c) =>
            c.req.headers.get("x-recover") === "yes"
              ? { ok: true }
              : c.req.headers.get("x-recover") === "bad"
                ? { ok: false }
                : c.req.headers.get("x-recover") === "resp"
                  ? new Response("custom-422", { status: 422 })
                  : undefined,
        },
        (c) => ({ got: c.body }),
      )
      // Query-only with async schema + async recovery (valid, invalid, reject)
      .get(
        "/query-async",
        {
          query: asyncQuerySchema,
          onValidationError: async (_issues, c) =>
            c.req.headers.get("x-recover") === "yes"
              ? { q: "good" }
              : c.req.headers.get("x-recover") === "bad"
                ? { q: "still-bad" }
                : undefined,
        },
        (c) => ({ q: c.query }),
      )
      .get(
        "/query-reject",
        {
          query: rejectingQuerySchema,
        },
        () => "unreachable",
      )
      // Generic lifecycle route (has beforeHandle) with async body schema + async recovery
      .group("/life", (g) =>
        g
          .beforeHandle(() => undefined)
          .post(
            "/body",
            {
              body: asyncBodySchema,
              onValidationError: async (_issues, c) =>
                c.req.headers.get("x-recover") === "yes"
                  ? { ok: true }
                  : c.req.headers.get("x-recover") === "bad"
                    ? { ok: false }
                    : c.req.headers.get("x-recover") === "resp"
                      ? new Response("life-422", { status: 422 })
                      : undefined,
            },
            (c) => ({ life: c.body }),
          )
          .post(
            "/sync",
            {
              body: bodySchema,
              onValidationError: (_issues, c) =>
                c.req.headers.get("x-recover") === "yes"
                  ? { ok: true }
                  : c.req.headers.get("x-recover") === "bad"
                    ? { ok: false }
                    : undefined,
            },
            (c) => ({ sync: c.body }),
          ),
      )

    const post = (path: string, recover?: string) => {
      const headers: Record<string, string> = { "content-type": "application/json" }
      if (recover !== undefined) headers["x-recover"] = recover
      return app.fetch(
        new Request(`http://localhost${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ ok: false }),
        }),
      )
    }

    expect((await post("/body-async", "yes")).status).toBe(200)
    expect((await post("/body-async", "bad")).status).toBe(422)
    expect((await post("/body-async", "resp")).status).toBe(422)
    expect((await post("/body-async")).status).toBe(422)

    expect(
      (
        await app.fetch(
          new Request("http://localhost/query-async?q=no", { headers: { "x-recover": "yes" } }),
        )
      ).status,
    ).toBe(200)
    expect(
      (
        await app.fetch(
          new Request("http://localhost/query-async?q=no", { headers: { "x-recover": "bad" } }),
        )
      ).status,
    ).toBe(422)
    expect((await app.fetch(new Request("http://localhost/query-async?q=no"))).status).toBe(422)
    expect((await app.fetch(new Request("http://localhost/query-reject?q=no"))).status).toBe(500)

    expect((await post("/life/body", "yes")).status).toBe(200)
    expect((await post("/life/body", "bad")).status).toBe(422)
    expect((await post("/life/body", "resp")).status).toBe(422)
    expect((await post("/life/body")).status).toBe(422)
    expect((await post("/life/sync", "yes")).status).toBe(200)
    expect((await post("/life/sync", "bad")).status).toBe(422)
    expect((await post("/life/sync")).status).toBe(422)
  })

  test("covers contextlessBareError, readProgramBody missing schema, withTimeout, onRequestFailure, runErrorHooks, and finishLifecycleContract", async () => {
    const host = makeHost()
    const req = new Request("http://localhost/lane")
    const finalize = (v: unknown) => (v instanceof Response ? v : new Response(JSON.stringify(v)))

    // contextlessBareError: Response, ResponseResult, plain Error
    const rResp = contextlessBareError(
      host,
      new Response("bare", { status: 418 }),
      req,
      {},
      undefined,
      getNeverAbortSignal(),
      getUnboundedRequestBudget(),
      undefined,
      wrapResponse,
    )
    expect(rResp.status).toBe(418)
    const rRes = contextlessBareError(
      host,
      status(409, { conflict: true }),
      req,
      {},
      undefined,
      getNeverAbortSignal(),
      getUnboundedRequestBudget(),
      undefined,
      wrapResponse,
    )
    expect(rRes.status).toBe(409)
    const rErr = contextlessBareError(
      host,
      new Error("boom"),
      req,
      {},
      undefined,
      getNeverAbortSignal(),
      getUnboundedRequestBudget(),
      undefined,
      wrapResponse,
    )
    expect(rErr.status).toBe(500)

    // readProgramBody without bodySchema -> 415
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RouteEntry fixture testing missing bodySchema guard
    const missingSchemaEntry = { program: { bodySchema: undefined } } as never
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RawContext fixture for readProgramBody guard
    const r415 = await readProgramBody(host, missingSchemaEntry, req, {} as never)
    expect(r415 !== undefined ? wrapResponse(r415).status : 0).toBe(415)

    // withTimeout: resolve, reject, and timeout abort
    const c1 = new AbortController()
    expect(await withTimeout(Promise.resolve("ok"), c1, () => "to", 500)).toBe("ok")
    const c2 = new AbortController()
    await expect(
      withTimeout(Promise.reject(new Error("rej")), c2, () => "to", 500),
    ).rejects.toThrow("rej")
    const c3 = new AbortController()
    expect(await withTimeout(new Promise<string>(() => {}), c3, () => "to", 5)).toBe("to")
    expect(c3.signal.aborted).toBe(true)

    // onRequestFailure: thrown Response, no onErrorHooks, with onErrorHooks
    expect(
      (
        await onRequestFailure(
          host,
          new Response("stop", { status: 403 }),
          req,
          undefined,
          finalize,
          wrapResponse,
        )
      ).status,
    ).toBe(403)
    const hostWithErr = makeHost({
      onErrorHooks: [() => new Response("caught", { status: 499 })],
    })
    expect(
      (
        await onRequestFailure(
          hostWithErr,
          new Error("oops"),
          req,
          undefined,
          finalize,
          wrapResponse,
        )
      ).status,
    ).toBe(499)

    // runErrorHooks: hook throws Response, hook throws Error, finalize throws
    const fakeCtx = { req, jsonReply: undefined, [CONTEXT_SET]: () => undefined }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RawContext for runErrorHooks unit test
    const ctxRef = fakeCtx as never
    const rHookThrowResp = await runErrorHooks(
      host,
      [
        () => {
          throw new Response("thrown-resp", { status: 429 })
        },
      ],
      undefined,
      new Error("orig"),
      ctxRef,
      finalize,
      wrapResponse,
    )
    expect(rHookThrowResp.status).toBe(429)

    const rHookThrowErr = await runErrorHooks(
      host,
      [
        () => {
          throw new Error("hook-crash")
        },
      ],
      undefined,
      new Error("orig"),
      ctxRef,
      finalize,
      wrapResponse,
    )
    expect(rHookThrowErr.status).toBe(500)

    const rFinalizeThrow = await runErrorHooks(
      host,
      [() => ({ a: 1 })],
      undefined,
      new Error("orig"),
      ctxRef,
      () => {
        throw new Error("finalize-crash")
      },
      wrapResponse,
    )
    expect(rFinalizeThrow.status).toBe(500)

    // finishLifecycleContract: async warn, violation, finalize throw, and check rejection
    const makeContractEntry = (
      check: () => Promise<{
        kind: "ok" | "warn" | "violation"
        value?: unknown
        message?: string
      }>,
    ) =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RouteEntry fixture for finishLifecycleContract async branches
      ({
        onError: [],
        responseContract: { definition: {}, runtime: { check } },
      }) as never

    const rWarn = await finishLifecycleContract(
      host,
      makeContractEntry(async () => ({ kind: "warn", value: { ok: 1 }, message: "w" })),
      ctxRef,
      finalize,
      wrapResponse,
      { ok: 1 },
    )
    expect(rWarn.status).toBe(200)

    const rViol = await finishLifecycleContract(
      host,
      makeContractEntry(async () => ({ kind: "violation", message: "bad" })),
      ctxRef,
      finalize,
      wrapResponse,
      { ok: 1 },
    )
    expect(rViol.status).toBe(500)

    const rFinErr = await finishLifecycleContract(
      host,
      makeContractEntry(async () => ({ kind: "ok", value: { ok: 1 } })),
      ctxRef,
      () => {
        throw new Error("render-crash")
      },
      wrapResponse,
      { ok: 1 },
    )
    expect(rFinErr.status).toBe(500)

    const rCheckRej = await finishLifecycleContract(
      host,
      makeContractEntry(() => Promise.reject(new Error("check-reject"))),
      ctxRef,
      finalize,
      wrapResponse,
      { ok: 1 },
    )
    expect(rCheckRej.status).toBe(500)
  })
})
