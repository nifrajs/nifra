import { expect, test } from "bun:test"
import {
  boundedJsonText,
  JsonByteLimitError,
  jsonResponse,
  plainError,
  plainValidationError,
  renderResult,
  toResponse,
} from "@nifrajs/kit/edge-kit"
import { hasResidentBody, recordResidentBodies } from "@nifrajs/kit/mount"
import {
  emitRequestErrorLog,
  renderBareError,
  resolveErrorLogDetail,
} from "../src/server/bare-error-lane.ts"
import { CONTEXT_REQUEST, CONTEXT_SET } from "../src/server/context-keys.ts"
import { jsonText } from "../src/server/json-text.ts"
import {
  applySetToResponse,
  applyStaticResponseHeaders,
  buildStaticResponseHeaders,
  headersInit,
  withStaticHeaderInit,
} from "../src/server/render-headers.ts"
import { denoResponseWithJsonBody } from "../src/server/render-json.ts"
import { residentBodyText } from "../src/server/resident-body-text.ts"
import { fusedRespond, fusedRespondNoSet, handedBackResponse } from "../src/server/respond.ts"
import {
  claimHandedOver,
  normalizeBodylessResponse,
  RESPONSE_BODY,
  recordResidentTexts,
  residentText,
  residentTextsOn,
  writableResponse,
} from "../src/server/response-ownership.ts"
import {
  bufferedPageResponse,
  markTaggedResponse,
  renderedFor,
  taggedResponseBody,
  taggedResponseOwner,
  withResidentText,
} from "../src/server/response-tag.ts"
import {
  denoRequestSlots,
  denoWireHeader,
  fallbackWaitUntil,
  requestOf,
  status,
} from "../src/server/runtime-core.ts"
import {
  mergeStaticHeaderRecord,
  normalizeStaticResponseHeaders,
  staticHeaderRecordCopy,
} from "../src/server/static-headers.ts"

const req = new Request("https://app/a?q=1")
const context = { [CONTEXT_REQUEST]: req, [CONTEXT_SET]: () => undefined }
const controls = { status: 201, _headers: { "x-id": "42" }, _cookies: ["a=1", "b=2"] }
const statics = buildStaticResponseHeaders(normalizeStaticResponseHeaders({ "X-Default": "yes" }))
test("JSON budgets match exact wire bytes including string escapes and boxed values", async () => {
  const entries = [
    null,
    0,
    -1,
    1.25,
    NaN,
    Infinity,
    true,
    false,
    "a\n😀",
    "\u0000é\ud800",
    Object(false),
    Object(1),
    Object("xy"),
    [null, undefined, "ok"],
    { x: undefined, n: { y: true } },
    new Date(0),
    { toJSON: () => 17 },
    JSON.parse('{"__proto__":2}'),
  ]
  for (const x of entries) {
    const text = JSON.stringify(x)
    const n = Buffer.byteLength(text)
    expect(boundedJsonText(x, n)).toEqual({ text, byteLength: n })
    expect(() => boundedJsonText(x, n - 1)).toThrow(JsonByteLimitError)
    expect(await jsonResponse(x).text()).toBe(text)
  }
  for (const v of [undefined, Symbol("none"), () => 1])
    expect(boundedJsonText(v, 3)).toBeUndefined()
  const cycle: unknown[] = []
  cycle.push(cycle)
  expect(() => boundedJsonText(cycle, 100)).toThrow()
  expect(() => boundedJsonText(1n, 100)).toThrow()
  expect(() => boundedJsonText({}, -1)).toThrow()
  expect(jsonText({ a: 1n })).toBe('{"a":"1"}')
  expect(await jsonResponse({ a: 1n }).json()).toEqual({ a: "1" })
  expect(() => jsonText(cycle)).toThrow()
  expect(() =>
    jsonText({
      toJSON() {
        throw Error("stop")
      },
    }),
  ).toThrow("stop")
})
test("renderers agree for plain values, early exits and explicit response controls", async () => {
  for (const tag of [false, true, {}]) {
    for (const defaults of [undefined, statics]) {
      for (const result of [
        null,
        "text",
        1,
        { ok: true },
        undefined,
        status(409, { ok: false }),
        status(204),
        new Response(null, { status: 302 }),
      ]) {
        const answers = [
          toResponse(result, {}, tag, defaults),
          fusedRespondNoSet(result, tag, defaults),
          fusedRespond(result, context, tag, defaults),
        ]
        for (const r of answers) {
          expect(r.status).toBe(answers[0]!.status)
          if (defaults) expect(r.headers.get("x-default")).toBe("yes")
        }
        expect(new Set(await Promise.all(answers.map((r) => r.text()))).size).toBe(1)
      }
      for (const value of [
        { a: "b" },
        undefined,
        plainError(429, "busy", { "x-id": "override" }),
        new Response("hello"),
      ]) {
        const r = fusedRespond(value, { ...context, [CONTEXT_SET]: () => controls }, tag, defaults)
        expect(r.headers.getSetCookie()).toEqual(controls._cookies)
        expect(r.headers.get("x-id")).toBe(r.status === 429 ? "override" : "42")
      }
    }
  }
  const custom = toResponse(
    { a: true },
    {},
    { renderJson: () => new Response("hook") },
    undefined,
    req,
  )
  expect(await custom.text()).toBe("hook")
  for (const status of [204, 205, 304]) expect(toResponse("unused", { status }).body).toBeNull()
  expect(
    renderResult(plainValidationError([{ message: "bad", path: ["x", { key: 1 }] }])).status,
  ).toBe(422)
  const many = plainValidationError(Array(101).fill({ message: "bad" }))
  expect(await many.toResponse().json()).toMatchObject({
    issues: Array(100).fill({ message: "bad" }),
  })
  expect(() => status(700)).toThrow()
})
test("header precedence, static validation and response ownership", async () => {
  expect(headersInit(controls)).toBeInstanceOf(Headers)
  for (const name of ["content-length", "a b", "__proto__"])
    expect(() => normalizeStaticResponseHeaders({ [name]: "1" })).toThrow()
  for (const value of [" a", "a\nb"])
    expect(() => normalizeStaticResponseHeaders({ x: value })).toThrow()
  expect(() => normalizeStaticResponseHeaders(JSON.parse('{"x":1}'))).toThrow()
  const base = statics.record
  expect(staticHeaderRecordCopy(statics)).toEqual(base)
  expect(mergeStaticHeaderRecord(base, { "X-Default": "own" })).toEqual({ "X-Default": "own" })
  expect(mergeStaticHeaderRecord(base, { "x-default": "own" })).toEqual({ "x-default": "own" })
  expect(withStaticHeaderInit(new Headers({ "x-default": "own" }), statics)).toBeInstanceOf(Headers)
  const copy = applySetToResponse(new Response(null), controls, req)
  expect(copy.headers.get("x-id")).toBe("42")
  expect(writableResponse(copy, req)).toBe(copy)
  expect(writableResponse(copy, new Request(req.url))).not.toBe(copy)
  const empty = new Response(null, { status: 204, headers: { "content-length": "5" } })
  expect(normalizeBodylessResponse(empty).headers.has("content-length")).toBe(false)
  const text = new Response("x")
  expect(await handedBackResponse(text, req).text()).toBe("x")
  expect(claimHandedOver(text)).toBe(false)
  const response = denoResponseWithJsonBody("{}", 200, { a: "1" })
  expect(response.headers.get("a")).toBe("1")
  expect(applyStaticResponseHeaders(new Response("ok"), statics).headers.get("x-default")).toBe(
    "yes",
  )
})
test("bridge markers preserve owner and resident payload identity", () => {
  const owner = {}
  const r = markTaggedResponse(new Response("hi"), "hi", owner, true)
  expect(renderedFor(r, owner)).toBe(true)
  expect(taggedResponseBody(r, new Set([owner]))).toBe("hi")
  expect(taggedResponseOwner(r)).toBe(owner)
  expect(taggedResponseBody(r, new Set())).toBeUndefined()
  const legacy = new Response("old")
  Reflect.set(legacy, RESPONSE_BODY, "old")
  expect(taggedResponseBody(legacy)).toBe("old")
  expect(taggedResponseBody(legacy, new Set([owner]))).toBeUndefined()
  expect(taggedResponseOwner(legacy)).toBeUndefined()
  const page = bufferedPageResponse(
    { status: 200, headers: { "x-page": "yes", "set-cookie": ["a=1", "b=2"] }, body: "page" },
    owner,
  )
  expect(taggedResponseBody(page)).toBe("page")
  recordResidentBodies()
  recordResidentTexts()
  expect(residentTextsOn()).toBe(true)
  const source = residentText(new Response("abc"), "abc")
  expect(hasResidentBody(source)).toBe(true)
  expect(residentBodyText.get(source)).toBe("abc")
  const next = withResidentText(new Response("abc"), source, owner)
  expect(taggedResponseBody(next)).toBe("abc")
  const fresh = new Response("fresh")
  expect(claimHandedOver(fresh)).toBe(true)
  expect(claimHandedOver(fresh)).toBe(false)
  expect(claimHandedOver(source)).toBe(false)
})
test("logging honors request detail and never serializes a fault to the caller", () => {
  const records: unknown[] = []
  const logger = {
    error(_message: string, fields?: Record<string, unknown>) {
      records.push(fields)
    },
  }
  for (const detail of ["none", "message", "full"] as const)
    emitRequestErrorLog(logger, resolveErrorLogDetail(detail), new TypeError("hidden"), { req })
  expect(records[0]).toEqual({ name: "Error", method: "GET", path: "/a" })
  expect(records[1]).toMatchObject({ detail: "hidden", name: "TypeError" })
  expect(records[2]).toHaveProperty("stack")
  expect(resolveErrorLogDetail()).toBeDefined()
  const render = (v: unknown) =>
    renderBareError(
      v,
      context,
      (value, set) => toResponse(value, set),
      () => ({}),
      (err) => records.push(err),
      renderResult,
    )
  expect(render(Error()).status).toBe(500)
  expect(render(new Response(null, { status: 403 })).status).toBe(403)
  expect(render(status(404)).status).toBe(404)
  expect(
    render(
      status(400, {
        toJSON() {
          throw Error()
        },
      }),
    ).status,
  ).toBe(500)
})
test("wire header access stops after materialization", () => {
  const inner = Symbol("request"),
    headers = Symbol("headers cache")
  const source = { [inner]: { header: (name: string) => name } }
  const slots = denoRequestSlots({ ...source, [headers]: undefined })
  expect(slots).toEqual({ inner, headers })
  expect(denoWireHeader(source, slots!, "a")).toBe("a")
  expect(denoWireHeader({ ...source, [headers]: {} }, slots!, "b")).toBeUndefined()
  expect(denoWireHeader({}, slots!, "a")).toBeUndefined()
  expect(requestOf(req)).toBe(req)
  fallbackWaitUntil(Promise.resolve())
})

import { hasLowercaseHeaderKeysMark, headerKeysAllLowercase } from "../src/server/header-case.ts"
import { define, isPlainPrototype, readsShippedTime } from "../src/server/json-shared.ts"
import { RESPONSE_RESULT } from "../src/server/runtime-core.ts"

test("lowercase proof and unusual JSON keys survive merges without mutating object prototypes", () => {
  const lower = staticHeaderRecordCopy(statics, true)
  expect(hasLowercaseHeaderKeysMark(lower)).toBe(true)
  expect(headerKeysAllLowercase(lower)).toBe(true)
  expect(headerKeysAllLowercase({ X: 1 })).toBe(false)
  const pair = mergeStaticHeaderRecord(statics.record, { a: "1", b: "2" }, true)
  expect(hasLowercaseHeaderKeysMark(pair)).toBe(true)
  const merged = mergeStaticHeaderRecord(statics.record, JSON.parse('{"__proto__":"x"}'), true)
  expect(Object.getPrototypeOf(merged)).toBe(Object.prototype)
  expect(Object.hasOwn(merged, "__proto__")).toBe(true)
  const out = {}
  define(out, "__proto__", 1)
  define(out, "ok", 2)
  expect(Object.hasOwn(out, "__proto__")).toBe(true)
  expect(isPlainPrototype(Object.prototype)).toBe(true)
  expect(readsShippedTime(new Date())).toBe(true)
  const raw = Reflect.get(JSON, "rawJSON")
  if (typeof raw === "function")
    expect(boundedJsonText(raw('"😀"'), 6)).toEqual({ text: '"😀"', byteLength: 6 })
})
test("body tags, header-only responses, fast paths and non-plain results", async () => {
  expect(await fusedRespondNoSet({ x: 1 }, false, undefined, true).json()).toEqual({ x: 1 })
  const set = { _headers: { "x-id": "own" } }
  for (const tag of [true, false]) {
    const withOwn = toResponse({ msg: 1 }, set, tag)
    expect(withOwn.headers.get("x-id")).toBe("own")
    expect(await withOwn.json()).toEqual({ msg: 1 })
  }
  const page = {
    [RESPONSE_RESULT]: true as const,
    toResponse: () => new Response("fallback"),
    toNodeBody: () => ({ status: 200, body: "page", headers: undefined }),
  }
  expect(await toResponse(page, {}, {}).text()).toBe("page")
  expect(await toResponse(page, {}).text()).toBe("fallback")
  expect(await renderResult(page).text()).toBe("fallback")
  const sent = new Response("once")
  await sent.text()
  expect(handedBackResponse(sent, req).status).toBe(500)
  expect(toResponse(sent, {}).status).toBe(500)
  const r = denoResponseWithJsonBody("1", 201, { "Content-Type": "custom" })
  expect(r.headers.get("content-type")).toBe("custom")
})
