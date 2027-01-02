import { describe, expect, test } from "bun:test"
import { FrameworkError, RouteConfigError } from "@nifrajs/kit/errors"
import {
  browserPathSegment,
  compileRoutePattern,
  decodePathSegment,
  decodeRouteParams,
  encodePathSegment,
  expandOptionalParams,
  fillRoutePath,
  isSameOriginPath,
  matchRoutePattern,
  sortRoutesBySpecificity,
} from "@nifrajs/kit/pattern"
import { isRegistrableMethod, Router } from "@nifrajs/kit/router"

test("each param is an own property of a plain object, walked or cached", () => {
  expect(() => compileRoutePattern("/x/:__proto__")).toThrow(RouteConfigError)
  for (const name of ["id", "toString", "valueOf"]) {
    const router = new Router<number>()
    router.add("GET", `/x/:${name}`, 1)
    // Twice more than once: the third lookup is answered from the match cache.
    for (let i = 0; i < 3; i++) {
      const match = router.find("GET", "/x/value")
      if (!match.found) throw new Error("no match")
      expect(Object.entries(match.params)).toEqual([[name, "value"]])
      expect(Object.getPrototypeOf(match.params)).toBe(Object.prototype)
    }
  }
})

test("several params keep declaration order and take nothing from an earlier longer match", () => {
  const router = new Router<string>()
  router.add("GET", "/a/:first/:second/:third", "three")
  router.add("GET", "/b/:x{[0-9]+}.:y/:z", "mixed")
  router.add("GET", "/b/*rest", "rest")
  const entries = (path: string) => {
    const match = router.find("GET", path)
    if (!match.found) throw new Error(`no match for ${path}`)
    return [match.payload, Object.entries(match.params)]
  }
  for (let i = 0; i < 3; i++) {
    expect(entries("/a/1/2/3")).toEqual([
      "three",
      [
        ["first", "1"],
        ["second", "2"],
        ["third", "3"],
      ],
    ])
    expect(entries("/b/7.css/last")).toEqual([
      "mixed",
      [
        ["x", "7"],
        ["y", "css"],
        ["z", "last"],
      ],
    ])
    // The mixed branch dead-ends after its capture, so the wildcard answers with its own alone.
    expect(entries("/b/7.css/last/more")).toEqual(["rest", [["rest", "7.css/last/more"]]])
  }
})

test("compiled patterns round-trip through both the trie and standalone matcher", () => {
  for (const [path, params] of [
    ["/", {}],
    ["/users/:id", { id: "a b" }],
    ["/x/:id{[0-9]+}", { id: "12" }],
    ["/file/:name.:ext", { name: "foo", ext: "js" }],
    ["/file/:name.:ext{js|ts}", { name: "index", ext: "ts" }],
    ["/x/*rest", { rest: "a/b c" }],
    ["/x/:lang{en|fr}", { lang: "en" }],
  ] as const) {
    const pattern = compileRoutePattern(path)
    expect(Object.isFrozen(pattern)).toBe(true)
    const router = new Router<string>()
    router.add("GET", pattern, path)
    const result = fillRoutePath(pattern, params)
    if (!result.ok) throw Error(path)
    for (let i = 0; i < 2; i++) {
      expect(matchRoutePattern(pattern, result.path)).toEqual({ matched: true, params })
      const match = router.find("GET", result.path)
      if (!match.found) throw Error(result.path)
      expect(decodeRouteParams(match.params)).toEqual(params)
      expect(match.payload).toBe(path)
    }
    expect(router.find("POST", result.path).found).toBe(false)
    expect(matchRoutePattern(pattern, "/never/used/route").matched).toBe(false)
  }
})
test("specificity favors static, mixed, parameter, then wildcard", () => {
  const paths = ["/a/*path", "/a/:slug", "/a/:slug.txt", "/a/fixed.txt"]
  const router = new Router<string>()
  for (const path of paths) router.add("GET", path, path)
  const ordered = sortRoutesBySpecificity(
    paths.map((path) => ({ pattern: compileRoutePattern(path) })),
  )
  expect(ordered.map((r) => r.pattern.pattern)).toEqual(paths.toReversed())
  for (const [i, value] of ["a/b", "a", "a.txt", "fixed.txt"].entries())
    expect(router.find("GET", `/a/${value}`)).toMatchObject({ found: true, payload: paths[i] })
  expect(() => router.add("GET", "/a/:slug", "duplicate")).toThrow(RouteConfigError)
  expect(() => router.add("bad method", "/bad", "bad")).toThrow(FrameworkError)
  expect(decodeRouteParams({ x: "%ZZ" })).toBeNull()
  expect(isRegistrableMethod("GET")).toBe(true)
  expect(isRegistrableMethod("bad method")).toBe(false)
  expect(expandOptionalParams("/a/:x?/:y?")).toEqual(["/a", "/a/:x", "/a/:x/:y"])
  expect(expandOptionalParams("/:x?")).toEqual(["/", "/:x"])
})
test("path encoding, malformed captures, constraints and untrusted redirects", () => {
  for (const param of ["abc", "50%", "a b", "ü", "?", "#", "a/b", "😀"])
    expect(decodePathSegment(encodePathSegment(param))).toBe(param)
  expect(browserPathSegment("a b")).toBe("a%20b")
  expect(decodePathSegment("%XZ")).toBeUndefined()
  for (const path of ["//evil", "https://other", "/\\other"])
    expect(isSameOriginPath(path)).toBe(false)
  expect(isSameOriginPath("/ok?x")).toBe(true)
  for (const path of ["/a/:id/:id", "/a/*rest/end", "bad", "/a/*bad!", "/a/:id/*id"])
    expect(() => compileRoutePattern(path)).toThrow(RouteConfigError)
  for (const [path, param] of [
    ["/x/:n", ""],
    ["/x/*n", ""],
  ] as const)
    expect(fillRoutePath(path, { n: param }).ok).toBe(false)
  expect(matchRoutePattern(compileRoutePattern("/x/:a"), "/x/%zz")).toMatchObject({
    matched: false,
    reason: "malformed",
  })
  expect(matchRoutePattern(compileRoutePattern("/x/:a{[0-9]+}"), "/x/xx").matched).toBe(false)
})

import {
  compareRoutePatternSpecificity,
  mixedSegmentSource,
  paramConstraint,
} from "@nifrajs/kit/pattern"
import { splitMixed } from "../src/router/pattern.ts"

test("mixed shape registration, validation and ordering remain deterministic", () => {
  for (const bad of ["/:", "/:0", "/:constructor.json", "/:a.:a", "/:__proto__"])
    expect(() => compileRoutePattern(bad)).toThrow()
  expect(splitMixed("things:batchGet")).toBeUndefined()
  expect(splitMixed("a:")).toBeUndefined()
  const patterns = [
    "/:a.:b",
    "/:a-:b",
    "/:a{red|blue}.:b",
    "/:a{red|blue|x}.:b",
    "/:a{[0-9]+}.:b",
    "/:a.json",
    "/:a.txt",
    "/a-:x",
    "/b-:x",
    "/:x-z",
    "/a-:x/:n",
  ].map(compileRoutePattern)
  for (const p of patterns)
    for (const q of patterns) {
      const d = compareRoutePatternSpecificity(p, q)
      expect(d + compareRoutePatternSpecificity(q, p)).toBe(0)
    }
  for (const c of ["{\\w+}", "{\\d}", "{[0-9]+}", "{one|two}"]) {
    expect(paramConstraint(c)).toBeDefined()
    expect(mixedSegmentSource(splitMixed(`a-:num${c}.:ext`)!)).toContain("a-")
  }
  for (const c of ["{[z-a]}", "{[a-z]{0}}", "{[a-z]{3,1}}"])
    expect(paramConstraint(c)).toBeUndefined()
  for (const p of [".", "..", "\ud800"]) {
    expect(() => encodePathSegment(p)).toThrow()
    expect(fillRoutePath("/:a.:b", { a: p, b: p }).ok).toBe(false)
  }
  expect(fillRoutePath("/:a.:b", {})).toMatchObject({ missing: ["a", "b"] })
  expect(fillRoutePath("/:a.:b", { a: "a.a", b: "end" }).ok).toBe(false)
  expect(isSameOriginPath("/%2e//other")).toBe(false)
  const router = new Router<number>()
  router.add("GET", "/x/:id", 1)
  router.add("POST", "/x/:id", 2)
  expect(() => router.add("PUT", "/x/:other", 3)).toThrow()
  for (let i = 0; i < 300; i++) expect(router.find("GET", `/x/${i}`).found).toBe(true)
  for (const method of ["POST", "GET", "PATCH"]) router.find(method, "/x/z")
})
test("the dynamic cache admits repeated keys and evicts older matches", () => {
  const r = new Router<number>()
  r.add("GET", "/:id", 1)
  for (let i = 0; i < 1024; i++) {
    const path = String(i)
    for (let k = 0; k < 3; k++)
      expect(r.find("GET", `/${path}`)).toMatchObject({ params: { id: path } })
  }
})
test("mixed siblings are ordered on insertion and shared across methods", () => {
  const r = new Router<number>()
  r.add("GET", "/:id.json", 1)
  r.add("GET", "/:id.txt", 2)
  r.add("POST", "/:id.json", 3)
  expect(r.find("GET", "/17.txt")).toMatchObject({ payload: 2 })
  expect(r.find("POST", "/17.json")).toMatchObject({ payload: 3 })
})

describe("static lookup index", () => {
  test("finds each of many same-length static paths, and only those", () => {
    const router = new Router<string>()
    const paths = Array.from({ length: 40 }, (_, i) => `/reports/${String(i).padStart(3, "0")}`)
    for (const path of paths) router.add("GET", path, path)
    for (const path of paths)
      expect(router.find("GET", path)).toMatchObject({ found: true, payload: path })
    for (const miss of ["/reports/040", "/reports/00x", "/xeports/000", "/reports/00"])
      expect(router.find("GET", miss).found).toBe(false)
    expect(router.find("GET", "/a/path/longer/than/every/static/route").found).toBe(false)
  })

  test("falls back to the map when no single position separates the paths", () => {
    const router = new Router<string>()
    // Every position takes only two values, so any one of them leaves eight paths in a group.
    const paths = Array.from({ length: 16 }, (_, i) => `/${i.toString(2).padStart(4, "0")}`)
    for (const path of paths) router.add("GET", path, path)
    for (const path of paths)
      expect(router.find("GET", path)).toMatchObject({ found: true, payload: path })
    expect(router.find("GET", "/0002").found).toBe(false)
  })

  test("a route added after a lookup is found", () => {
    const router = new Router<string>()
    router.add("GET", "/one", "one")
    expect(router.find("GET", "/two").found).toBe(false)
    router.add("GET", "/two", "two")
    expect(router.find("GET", "/two")).toMatchObject({ found: true, payload: "two" })
  })
})
