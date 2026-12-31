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

test("compiled dispatch preserves declaration order, precedence, 405, HEAD, custom methods, and late add()", () => {
  const r = new Router<string>()
  r.add("GET", "/", "root")
  r.add("GET", "/health", "health")
  r.add("GET", "/users/:id", "user")
  r.add("GET", "/users/:id/posts", "user-posts")
  r.add("GET", "/users/:id/posts/:postId", "user-post")
  r.add("POST", "/users/:id/posts/:postId", "create-user-post")
  r.add("PUT", "/api/v1/:a/:b/:c/:d", "four-params")
  r.add("DELETE", "/a/:x/c/f", "static-end-param")
  r.add("PROPFIND", "/dav/*path", "dav")
  r.add("GET", "/a/*rest", "wild")
  r.add("GET", "/café/:id", "cafe")

  // Declaration order and fresh params objects
  const m1 = r.find("GET", "/users/1/posts/2")
  const m2 = r.find("GET", "/users/3/posts/4")
  expect(m1).toEqual({
    found: true,
    payload: "user-post",
    params: { id: "1", postId: "2" },
  })
  expect(m2).toEqual({
    found: true,
    payload: "user-post",
    params: { id: "3", postId: "4" },
  })
  if (m1.found && m2.found) {
    expect(Object.keys(m1.params)).toEqual(["id", "postId"])
    expect(m1.params).not.toBe(m2.params)
  }

  // Deep linear chain, static-ending param route, wildcard, custom method, non-ASCII static prefix
  expect(r.find("PUT", "/api/v1/p/q/r/s")).toEqual({
    found: true,
    payload: "four-params",
    params: { a: "p", b: "q", c: "r", d: "s" },
  })
  expect(r.find("DELETE", "/a/mid/c/f")).toEqual({
    found: true,
    payload: "static-end-param",
    params: { x: "mid" },
  })
  // Falls through DELETE /a/:x/c/f to GET /a/*rest -> exact 405 reporting.
  expect(r.find("DELETE", "/a/mid/c/f/extra")).toEqual({
    found: false,
    reason: "method-not-allowed",
    allowed: ["GET", "HEAD"],
  })
  expect(r.find("PROPFIND", "/dav/dir/file.txt")).toEqual({
    found: true,
    payload: "dav",
    params: { path: "dir/file.txt" },
  })
  expect(r.find("GET", "/a/")).toEqual({ found: true, payload: "wild", params: { rest: "" } })
  expect(r.find("GET", "/caf%C3%A9/9")).toEqual({
    found: true,
    payload: "cafe",
    params: { id: "9" },
  })

  // Empty segment and trailing slash remain strict
  expect(r.find("GET", "/users/")).toEqual({ found: false, reason: "not-found" })
  expect(r.find("GET", "/users//posts/2")).toEqual({ found: false, reason: "not-found" })
  expect(r.find("GET", "/users/1/posts/2/")).toEqual({ found: false, reason: "not-found" })

  // Implicit HEAD fallback and 405 allowed list
  expect(r.find("HEAD", "/health")).toEqual({ found: true, payload: "health", params: {} })
  expect(r.find("HEAD", "/users/42")).toEqual({
    found: true,
    payload: "user",
    params: { id: "42" },
  })
  const m405 = r.find("PATCH", "/users/1/posts/2")
  expect(m405.found).toBe(false)
  if (!m405.found && m405.reason === "method-not-allowed") {
    expect(m405.allowed.sort()).toEqual(["GET", "HEAD", "POST"])
  } else {
    throw new Error("expected method-not-allowed")
  }
  expect(r.find("GET", "/missing/123")).toEqual({ found: false, reason: "not-found" })

  // Late add() invalidates compiled matchers: explicit HEAD, static over param, mixed sibling
  r.add("HEAD", "/users/:id", "head-user")
  expect(r.find("HEAD", "/users/42")).toEqual({
    found: true,
    payload: "head-user",
    params: { id: "42" },
  })
  expect(r.find("HEAD", "/health")).toEqual({ found: true, payload: "health", params: {} })

  r.add("GET", "/users/me", "me")
  expect(r.find("GET", "/users/me")).toEqual({ found: true, payload: "me", params: {} })

  r.add("GET", "/users/:name.json", "user-json")
  expect(r.find("GET", "/users/ada.json")).toEqual({
    found: true,
    payload: "user-json",
    params: { name: "ada" },
  })
  expect(r.find("GET", "/users/me")).toEqual({ found: true, payload: "me", params: {} })
  expect(r.find("GET", "/users/42")).toEqual({
    found: true,
    payload: "user",
    params: { id: "42" },
  })
})

test("compiled dispatch preserves backtracking across static, param, and wildcard siblings", () => {
  const r = new Router<string>()
  r.add("GET", "/a/b/c/d", "s-d")
  r.add("GET", "/a/b/:y/z", "p-yz")
  r.add("GET", "/a/:x/c/f", "p-xf")
  r.add("GET", "/a/*rest", "wild")

  expect(r.find("GET", "/a/b/c/d")).toEqual({ found: true, payload: "s-d", params: {} })
  expect(r.find("GET", "/a/b/q/z")).toEqual({ found: true, payload: "p-yz", params: { y: "q" } })
  expect(r.find("GET", "/a/b/c/f")).toEqual({ found: true, payload: "p-xf", params: { x: "b" } })
  expect(r.find("GET", "/a/b/c/other")).toEqual({
    found: true,
    payload: "wild",
    params: { rest: "b/c/other" },
  })
})

test("compiled dispatch supports wide fan-out beyond jump span (>64 ASCII range)", () => {
  const r = new Router<string>()
  r.add("GET", "/api/!bang/:id", "bang")
  r.add("GET", "/api/~tilde/:id", "tilde")
  r.add("GET", "/api/a/:id", "alpha")
  expect(r.find("GET", "/api/!bang/1")).toEqual({
    found: true,
    payload: "bang",
    params: { id: "1" },
  })
  expect(r.find("GET", "/api/~tilde/2")).toEqual({
    found: true,
    payload: "tilde",
    params: { id: "2" },
  })
  expect(r.find("GET", "/api/a/3")).toEqual({ found: true, payload: "alpha", params: { id: "3" } })
})

test("a rejected duplicate or conflicting add leaves compiled dispatch unchanged", () => {
  const r = new Router<string>()
  r.add("GET", "/u/:id", "orig")
  expect(r.find("GET", "/u/7")).toEqual({ found: true, payload: "orig", params: { id: "7" } })
  expect(() => r.add("GET", "/u/:id", "dup")).toThrow(RouteConfigError)
  expect(() => r.add("POST", "/u/:userId", "conflict")).toThrow(RouteConfigError)
  expect(r.find("GET", "/u/7")).toEqual({ found: true, payload: "orig", params: { id: "7" } })
  expect(r.find("POST", "/u/7")).toEqual({
    found: false,
    reason: "method-not-allowed",
    allowed: ["GET", "HEAD"],
  })
})

test("compiled mixed segments preserve specificity, constraints, and 404/405 with uncovered non-GET shapes", () => {
  const r = new Router<string>()
  // Non-GET dynamic route added BEFORE any GET route.
  r.add("PUT", "/only-put/:id", "put-id")
  r.add("GET", "/files/fixed.json", "static-json")
  r.add("GET", "/files/:name.json", "mixed-json")
  r.add("GET", "/files/:name.txt", "mixed-txt")
  r.add("GET", "/files/:fallback", "param-fallback")
  r.add("GET", "/v:major.:minor/info", "mixed-2p")
  r.add("GET", "/tag/:slug{[a-z]+}", "constrained")
  r.add("GET", "/post-:id/comments", "mixed-sub")

  expect(r.find("GET", "/files/fixed.json")).toEqual({
    found: true,
    payload: "static-json",
    params: {},
  })
  expect(r.find("GET", "/files/report.json")).toEqual({
    found: true,
    payload: "mixed-json",
    params: { name: "report" },
  })
  expect(r.find("GET", "/files/a.json.json")).toEqual({
    found: true,
    payload: "mixed-json",
    params: { name: "a.json" },
  })
  expect(r.find("GET", "/files/notes.txt")).toEqual({
    found: true,
    payload: "mixed-txt",
    params: { name: "notes" },
  })
  expect(r.find("GET", "/files/.json")).toEqual({
    found: true,
    payload: "param-fallback",
    params: { fallback: ".json" },
  })
  expect(r.find("GET", "/v12.34/info")).toEqual({
    found: true,
    payload: "mixed-2p",
    params: { major: "12", minor: "34" },
  })
  expect(r.find("GET", "/v12.34/other")).toEqual({ found: false, reason: "not-found" })
  expect(r.find("GET", "/tag/hello")).toEqual({
    found: true,
    payload: "constrained",
    params: { slug: "hello" },
  })
  expect(r.find("GET", "/tag/HELLO")).toEqual({ found: false, reason: "not-found" })
  expect(r.find("GET", "/post-42/comments")).toEqual({
    found: true,
    payload: "mixed-sub",
    params: { id: "42" },
  })
  // Non-GET shape added before GET must still return 405 until GET covers it.
  expect(r.find("GET", "/only-put/99")).toEqual({
    found: false,
    reason: "method-not-allowed",
    allowed: ["PUT"],
  })
  r.add("GET", "/only-put/:id", "get-id")
  expect(r.find("GET", "/only-put/99")).toEqual({
    found: true,
    payload: "get-id",
    params: { id: "99" },
  })
  expect(r.find("GET", "/only-put/99/extra")).toEqual({ found: false, reason: "not-found" })
})
