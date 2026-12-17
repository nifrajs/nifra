import { expect, test } from "bun:test"
import vm from "node:vm"
import {
  assuranceEvidenceFor,
  evidenceProvenance,
  validEvidence,
  validMethod,
} from "@nifrajs/kit/assurance"
import { compileRoutePattern, fillRoutePath, matchRoutePattern } from "@nifrajs/kit/pattern"
import { Router } from "@nifrajs/kit/router"
import { emitRequestErrorLog, renderBareError } from "@nifrajs/kit/server/bare-error-lane"
import { applyTransportCap, markTransportCap } from "@nifrajs/kit/server/body"
import { guardDecodedValue } from "@nifrajs/kit/server/proto-guard"
import { buildStaticResponseHeaders, toResponse } from "@nifrajs/kit/server/respond"
import { plainRenderHeaders, status } from "@nifrajs/kit/server/runtime-core"
import {
  mergeStaticHeaderRecord,
  normalizeStaticResponseHeaders,
} from "@nifrajs/kit/server/static-headers"
import { validateStandard } from "@nifrajs/kit/standard"
import type { CtxSet, Logger, RawContext } from "@nifrajs/kit/types"

// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test doubles stand in for the full contract types.
const double = <T>(value: unknown): T => value as T

test("strip mode rejects a poisoned key it cannot delete", () => {
  const record = { ok: 1 }
  Object.defineProperty(record, "constructor", {
    value: { prototype: {} },
    enumerable: true,
    configurable: false,
  })
  expect(() => guardDecodedValue(record, "strip")).toThrow()
  const removable = { constructor: { prototype: {} }, ok: 1 }
  expect(guardDecodedValue(removable, "strip")).toEqual({ ok: 1 })
})

test("only exact method tokens narrow to Method, and evidence provenance is checked", () => {
  expect(validMethod("GET")).toBe(true)
  expect(validMethod("get")).toBe(false)
  const evidence = { id: "csrf.token", source: "mw", provenance: "other" }
  expect(validEvidence(evidence)).toBe(false)
  expect(validEvidence({ ...evidence, provenance: "declared" })).toBe(true)
  expect(validEvidence({ id: "csrf.token", source: "mw" })).toBe(true)
})

test("runtime evidence outranks declared evidence for the same claim in either order", () => {
  const declared = {
    id: "csrf.token",
    source: "mw",
    scope: "global",
    provenance: "declared",
  } as const
  const runtime = { id: "csrf.token", source: "mw", scope: "global" } as const
  for (const order of [
    [declared, runtime],
    [runtime, declared],
  ] as const) {
    const [only] = assuranceEvidenceFor(order, "GET", "/x")
    expect(assuranceEvidenceFor(order, "GET", "/x")).toHaveLength(1)
    expect(only === undefined ? undefined : evidenceProvenance(only)).toBe("runtime")
  }
  const [alone] = assuranceEvidenceFor([declared, declared], "GET", "/x")
  expect(alone === undefined ? undefined : evidenceProvenance(alone)).toBe("declared")
})

test("filling checks the route constraint on the encoded value", () => {
  expect(fillRoutePath("/x/:id{[0-9]+}", { id: "xx" })).toEqual({
    ok: false,
    missing: [],
    invalid: ["id"],
  })
  expect(fillRoutePath("/x/:id{[0-9]+}", { id: "12" })).toEqual({ ok: true, path: "/x/12" })
  expect(fillRoutePath("/x/*rest", { rest: "a//b" })).toEqual({ ok: true, path: "/x/a/b" })
  expect(fillRoutePath("/x/*rest", {})).toEqual({ ok: false, missing: ["rest"], invalid: [] })
})

test("the standalone matcher accepts an empty wildcard capture like the trie, but not a missing slash", () => {
  const compiled = compileRoutePattern("/x/*rest")
  expect(matchRoutePattern(compiled, "/x/")).toMatchObject({ matched: true, params: { rest: "" } })
  expect(matchRoutePattern(compiled, "/x").matched).toBe(false)
  const router = new Router<string>()
  router.add("GET", "/x/*rest", "wild")
  expect(router.find("GET", "/x/")).toMatchObject({ found: true, params: { rest: "" } })
})

test("compiled mixed segment parts cannot be edited after compilation", () => {
  const compiled = compileRoutePattern("/:id.txt")
  const segment = compiled.segments[0]
  expect(segment?.kind).toBe("mixed")
  if (segment?.kind !== "mixed") return
  expect(Object.isFrozen(segment.parts)).toBe(true)
  for (const part of segment.parts) expect(Object.isFrozen(part)).toBe(true)
})

test("status() renders bodyless statuses without a body, honors header case and rejects unserializable bodies", async () => {
  for (const code of [204, 205, 304] as const) {
    const response = status(code, { ok: true }).toResponse()
    expect(response.status).toBe(code)
    expect(await response.text()).toBe("")
  }
  const typed = status(400, { a: 1 }, { headers: { "Content-Type": "application/problem+json" } })
  expect(typed.toResponse().headers.get("content-type")).toBe("application/problem+json")
  expect(status(200, { a: 1 }).toResponse().headers.get("content-type")).toContain("json")
  expect(() => status(200, Symbol("x")).toResponse()).toThrow(TypeError)
  expect(await status(200).toResponse().text()).toBe("")
})

test("an explicit header replaces an ambient one in any spelling", () => {
  expect(plainRenderHeaders({ "X-Id": "explicit" }, { "x-id": "ambient", other: "1" })).toEqual({
    other: "1",
    "X-Id": "explicit",
  })
  expect(plainRenderHeaders({ "x-id": "explicit" }, { "X-Id": "ambient" })).toEqual({
    "x-id": "explicit",
  })
  expect(plainRenderHeaders(undefined, { a: "1" })).toEqual({ a: "1" })
  expect(plainRenderHeaders({ a: "1" }, undefined)).toEqual({ a: "1" })
})

test("error logging and recognition never interrupt the fallback response", () => {
  const entries: unknown[] = []
  const logger = double<Logger>({ error: (_: string, fields: unknown) => entries.push(fields) })
  expect(() => emitRequestErrorLog(logger, "full", Object.create(null), undefined)).not.toThrow()
  expect(entries[0]).toMatchObject({ detail: "[unprintable]" })
  const failing = {
    get toResponse(): never {
      throw new Error("getter")
    },
  }
  const logged: unknown[] = []
  const result = renderBareError(
    new Proxy(failing, {
      get(target, key) {
        if (typeof key === "symbol") throw new Error("recognition")
        return Reflect.get(target, key)
      },
    }),
    double<RawContext>({}),
    (value) => value,
    () => double<CtxSet>({}),
    (error) => logged.push(error),
    (response) => response,
  )
  expect(logged).toHaveLength(1)
  expect(double<{ plain?: { status?: number } }>(result).plain?.status).toBe(500)
})

test("a later spelling of a header replaces an earlier one in either order", () => {
  expect(mergeStaticHeaderRecord({}, { "X-Id": "first", "x-id": "second" })).toEqual({
    "x-id": "second",
  })
  expect(mergeStaticHeaderRecord({}, { "x-id": "first", "X-Id": "second" })).toEqual({
    "X-Id": "second",
  })
  expect(mergeStaticHeaderRecord({ "x-id": "static" }, { "X-ID": "own" })).toEqual({
    "X-ID": "own",
  })
})

test("a promise from another realm is awaited, not read as a finished result", async () => {
  const foreign = vm.runInNewContext("Promise.resolve({ issues: [{ message: 'bad' }] })")
  expect(foreign instanceof Promise).toBe(false)
  const schema = double<Parameters<typeof validateStandard>[0]>({
    "~standard": { version: 1, vendor: "test", validate: () => foreign },
  })
  const outcome = await validateStandard(schema, {})
  expect(outcome.ok).toBe(false)
})

test("a header the request set equal to an enclosing default survives queued cookies", () => {
  const group = buildStaticResponseHeaders(normalizeStaticResponseHeaders({ "x-scope": "child" }), {
    "x-scope": "parent",
  })
  const answer = (cookies: string[] | undefined) =>
    toResponse(
      { ok: true },
      double<CtxSet>({ _headers: { "x-scope": "parent" }, _cookies: cookies }),
      false,
      group,
    )
  expect(answer(undefined).headers.get("x-scope")).toBe("parent")
  const withCookie = answer(["a=1"])
  expect(withCookie.headers.get("x-scope")).toBe("parent")
  expect(withCookie.headers.get("set-cookie")).toBe("a=1")
})

test("a body read after a buffered read replays the bytes, whether or not it was inspected first", async () => {
  for (const inspectFirst of [true, false]) {
    const request = new Request("http://x/", { method: "POST", body: "hello" })
    markTransportCap(request, 100)
    applyTransportCap(request, request)
    if (inspectFirst) void request.body
    await request.bytes()
    expect(await new Response(request.body).text()).toBe("hello")
  }
})

test("a legacy declared record never outranks an explicit declared one", () => {
  const evidence = assuranceEvidenceFor(
    [
      double({ id: "auth", source: "declared", provenance: "declared" }),
      double({ id: "auth", source: "declared" }),
    ],
    "GET",
    "/x",
  )
  expect(evidence.map(evidenceProvenance)).toEqual(["declared"])
})

test("a mixed-case Content-Type on a tagged JSON reply is kept, not doubled", () => {
  const response = toResponse(
    status(200, {}, { headers: { "Content-Type": "application/problem+json" } }),
    double<CtxSet>({}),
    true,
  )
  expect(response.headers.get("content-type")).toBe("application/problem+json")
})

test("a result whose then is not callable stays synchronous", () => {
  const schema = double<Parameters<typeof validateStandard>[0]>({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () => Object.assign({ value: 123 }, JSON.parse('{"then":null}')),
    },
  })
  expect(validateStandard(schema, 1)).toEqual({ ok: true, value: 123 })
})
