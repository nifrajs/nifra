import { expect, test } from "bun:test"
import {
  isRoutableMethod,
  jsonError,
  pathnameOf,
  plainError,
  urlPartsOf,
  varyOn,
} from "../src/server/http.ts"
import { answerNotFound, notFoundInput } from "../src/server/not-found-answer.ts"
import { guardDecodedValue, guardParsedValue, parseJsonGuarded } from "../src/server/proto-guard.ts"
import {
  isJsonMediaType,
  isUrlEncodedForm,
  queryObjectOf,
  readBoundedForm,
  searchOf,
} from "../src/server/query.ts"
import { isResponseResult } from "../src/server/runtime-core.ts"

test("method grammar includes custom tokens with a letter first", () => {
  for (const m of [
    "GET",
    "POST",
    "PATCH",
    "HEAD",
    "DELETE",
    "OPTIONS",
    "PUT",
    "A",
    "Z-09",
    "B".repeat(32),
  ])
    expect(isRoutableMethod(m)).toBe(true)
  for (const m of ["", "1", "-", "a", "A/", "A:", "A@", "A[", "A ", "Z".repeat(33)])
    expect(isRoutableMethod(m)).toBe(false)
  for (const headers of [undefined, { "x-a": "yes" }]) {
    for (const res of [
      jsonError(403, "no", headers),
      plainError(403, "no", headers).toResponse(),
    ]) {
      expect(res.status).toBe(403)
      expect(res.headers.get("x-a")).toBe(headers ? "yes" : null)
    }
  }
  for (const [v, out] of [
    [null, "B, C"],
    [" ", "B, C"],
    ["*", "*"],
    ["b, c", "b, c"],
    ["B", "B, C"],
    ["C, A", "C, A, B"],
  ] as const)
    expect(varyOn(v, ["B", "C"])).toBe(out)
})

test("URL fragments, empty searches and pathless authorities", () => {
  for (const [url, path, search] of [
    ["a", "/", ""],
    ["https://host", "/", ""],
    ["/", "/", ""],
    ["/?", "/", "?"],
    ["https://a/a?b#c", "/a", "?b"],
    ["/a#b?c", "/a", ""],
    ["/b?q", "/b", "?q"],
    ["//a#", "//a", ""],
    ["https://a/foo", "/foo", ""],
  ] as const) {
    expect(urlPartsOf(url)).toEqual({ pathname: path, search })
    expect(pathnameOf(url)).toBe(path)
    expect(searchOf(url)).toBe(search)
  }
})

test("query grammar agrees with URLSearchParams and does not inherit keys", async () => {
  for (const q of [
    "",
    "?",
    "?a",
    "a=",
    "?=a&&k&x&",
    "a=b=c&foo&flag=&tail",
    "?+a+=b+c&%61=1&a=2&a=3",
    "a=a&%xx=%ff&b=%ZZ",
    "__proto__=x&toString=3",
    "?a=1&a=2&a=3",
    "?%20=+%2B&x=y",
    "?a=%FF&b=3&b=4",
  ]) {
    const out = queryObjectOf(q)
    expect(Object.getPrototypeOf(out)).toBeNull()
    const params = new URLSearchParams(q)
    expect(Object.keys(out)).toEqual([...new Set(params.keys())])
    for (const key of params.keys()) {
      const values = params.getAll(key)
      expect(out[key]).toEqual(values.length === 1 ? values[0] : values)
    }
  }
  const req = (body: string) => new Request("https://app/", { method: "POST", body })
  const blank = await readBoundedForm(req(""), 0)
  expect(Object.isFrozen(blank)).toBe(false)
  expect(await readBoundedForm(req("a=b"), 3)).toEqual({ a: "b" })
  expect(isResponseResult(await readBoundedForm(req("a=b"), 2))).toBe(true)
})

test("media type essence ignores parameters, casing and permitted whitespace", () => {
  for (const type of [
    "application/json",
    "application/json ",
    "application/json; charset=utf-8",
    "application/json;charset=UTF-8",
    "application/json\t ;x",
    "application/+json",
    "application/custom+json;foo=a b",
    "application/problem+json\t ",
    "APPLICATION/JSON",
    " APPLICATION/A+JSON ; a",
  ])
    expect(isJsonMediaType(type)).toBe(true)
  for (const type of [
    "",
    "application/",
    "application/jsonx",
    "application/json a",
    "text/json",
    "text/one+json",
    "application/a b+json",
    "application/s+jsonx",
    "application/x;+json",
    "x",
    "application/xml;type=application/json",
  ])
    expect(isJsonMediaType(type)).toBe(false)
  for (const type of [
    "application/x-www-form-urlencoded",
    "application/x-www-form-urlencoded;x",
    " APPLICATION/X-WWW-FORM-URLENCODED ; x",
  ])
    expect(isUrlEncodedForm(type)).toBe(true)
  expect(isUrlEncodedForm("application/x-www-form-urlencodedx")).toBe(false)
})

test("miss handlers preserve error responses, reject consumed bodies and demote successes", async () => {
  const req = new Request("https://app/missing?q", { headers: { a: "b" } })
  const input = notFoundInput(req, "/missing", { env: 1 })
  expect(input.method).toBe("GET")
  expect(input.url).toBe(req.url)
  expect(input.pathname).toBe("/missing")
  expect(input.headers).toBe(req.headers)
  expect(input.header("a")).toBe("b")
  expect(input.platform?.env).toBe(1)
  expect(input.signal.aborted).toBe(false)
  const reply = (fn: () => unknown, method = "GET") =>
    answerNotFound(
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: simulate a JavaScript handler returning an invalid result.
      fn as () => Response | undefined,
      { ...input, method },
      (r) => (r instanceof Response ? r : r.toResponse()),
      () => new Response(null, { status: 500 }),
    )
  expect((await reply(() => undefined)).status).toBe(404)
  expect((await reply(() => null)).status).toBe(500)
  expect((await reply(() => Promise.reject(Error()))).status).toBe(500)
  expect(
    (
      await reply(() => {
        throw undefined
      })
    ).status,
  ).toBe(500)
  expect((await reply(() => Response.error())).status).toBe(500)
  expect((await reply(() => new Response(null, { status: 410 }), "bad")).status).toBe(404)
  const spent = new Response("x")
  await spent.text()
  expect((await reply(() => spent)).status).toBe(500)
  for (const status of [200, 201, 299, 300, 304, 410]) {
    const r = new Response(null, { status, headers: { a: "yes" } })
    for (const f of [
      () => r,
      () => Promise.resolve(r),
      () => {
        throw r
      },
      () => Promise.reject(r),
    ]) {
      const res = await reply(f)
      expect(res.status).toBe(status < 300 ? 404 : status)
      expect(res.headers.get("a")).toBe("yes")
      expect(res === r).toBe(status >= 300)
    }
  }
})

test("both tree guards retain ordinary data and apply every prototype policy", () => {
  for (const good of [
    null,
    1,
    "x",
    false,
    {},
    [1, null, ["s"]],
    { constructor: null },
    { constructor: 0 },
    { constructor: 1 },
    { constructor: "x" },
    { constructor: {} },
    { constructor: { other: 1 } },
    { _12345678: null, c1234567890: { prototype: 1 } },
  ]) {
    expect(guardParsedValue(good, "reject")).toBe(good)
    expect(guardDecodedValue(good, "reject")).toBe(good)
  }
  for (const token of ['{"__proto__":2}', '{"constructor":{"prototype":null}}']) {
    for (const policy of ["strip", "reject", "ignore"] as const) {
      const obj = () => JSON.parse(token)
      if (policy === "reject") {
        expect(() => parseJsonGuarded(`{"a":[0,null,{"b":${token}}]}`, policy)).toThrow()
        for (const x of [
          new Map([[obj(), 0]]),
          new Map([[0, obj()]]),
          new Set([null, obj()]),
          [obj()],
          { k: obj() },
        ])
          expect(() => guardDecodedValue(x, policy)).toThrow()
      } else {
        const expected = policy === "ignore" ? obj() : {}
        expect(parseJsonGuarded(token, policy)).toEqual(expected)
        expect(guardDecodedValue(obj(), policy)).toEqual(expected)
      }
    }
  }
  expect(() => parseJsonGuarded("invalid", "ignore")).toThrow()
  const many = Array.from({ length: 1025 }, () => ({ a: 1 }))
  expect(guardParsedValue(many, "reject")).toBe(many)
})

test("decoded graph handles shared leaves, cycles, typed data and expanded size", () => {
  const loop: unknown[] = []
  loop.push(loop)
  expect(() => guardDecodedValue(loop, "ignore")).toThrow()
  const leaf = { a: "a" }
  const repeated = [
    leaf,
    leaf,
    null,
    1,
    new Date(),
    new Map(),
    new Set(),
    new ArrayBuffer(2),
    new Uint8Array(),
    new URL("https://test"),
  ]
  expect(guardDecodedValue(repeated, "reject")).toBe(repeated)
  expect(() => guardDecodedValue(/a/, "ignore")).toThrow()
  const pattern = /a/
  expect(guardDecodedValue(pattern, "reject", true)).toBe(pattern)
  const expansion = Array(101).fill(Array(999).fill(leaf))
  expect(() => guardDecodedValue(expansion, "strip")).toThrow()
})

test("async missing answers distinguish resolving and rejecting undefined", async () => {
  const input = notFoundInput(new Request("https://app/"), "/", undefined)
  for (const throws of [true, false]) {
    expect(
      await answerNotFound(
        () => (throws ? Promise.reject(undefined) : Promise.resolve(undefined)),
        input,
        (r) => (r instanceof Response ? r : r.toResponse()).status,
        () => 500,
      ),
    ).toBe(throws ? 500 : 404)
  }
  for (const r of [jsonError(410, "gone"), plainError(410, "gone").toResponse()])
    expect(await r.json()).toEqual({ ok: false, error: "gone" })
  expect(queryObjectOf("")).toBe(queryObjectOf("?"))
  expect(Object.isFrozen(queryObjectOf(""))).toBe(true)
})
test("decoded leaves stay opaque and array walks stop before inherited slots", () => {
  for (const leaf of [
    new Date(),
    new URL("https://app/"),
    new Uint8Array(1),
    new ArrayBuffer(1),
    /x/,
  ]) {
    Object.defineProperty(leaf, "field", {
      enumerable: true,
      get() {
        throw Error("opaque")
      },
    })
    expect(guardDecodedValue(leaf, "reject", true)).toBe(leaf)
  }
  const shared = {}
  expect(guardDecodedValue(Array(100001).fill(shared), "strip")).toHaveLength(100001)
  expect(() => guardDecodedValue(Array(100002).fill(shared), "strip")).toThrow()
  for (const array of [[], [null, 0, 1, true, "x", {}]]) {
    const values = new Proxy(array, {
      get(target, key, receiver) {
        if (key === String(array.length)) throw Error("past end")
        return Reflect.get(target, key, receiver)
      },
    })
    expect(guardParsedValue(values, "reject")).toBe(values)
    expect(guardDecodedValue(values, "reject")).toBe(values)
  }
  const list: unknown[] = []
  // An own data property that happens to be named `__proto__`; the prototype itself is untouched.
  const poisoned = "__proto__"
  Object.defineProperty(list, poisoned, { enumerable: true, value: true })
  expect(guardParsedValue(list, "reject")).toBe(list)
  expect(guardDecodedValue(list, "reject")).toBe(list)
})
