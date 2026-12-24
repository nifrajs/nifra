import { expect, test } from "bun:test"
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

test("matches stay right while the cache rests on new paths and comes back", () => {
  const router = new Router<number>()
  router.add("GET", "/users/:id", 1)
  const check = (id: string) =>
    expect(router.find("GET", `/users/${id}`)).toEqual({ found: true, payload: 1, params: { id } })
  for (let i = 0; i < 3; i++) check("hot")
  // Past one failed sample, through the whole rest, into the next sample.
  for (let i = 0; i < 20_000; i++) check(String(i))
  for (let i = 0; i < 40_000; i++) check(`again-${i % 4}`)
})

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
