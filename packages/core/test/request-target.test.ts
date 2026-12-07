import { describe, expect, test } from "bun:test"
import { needsResolving, resolveDotSegments } from "../src/server/request-target.ts"

describe("needsResolving", () => {
  test("finds a dot segment, raw or encoded in either case, and a backslash", () => {
    for (const target of [
      "/users/..",
      "/users/../posts",
      "/users/%2e%2e/posts",
      "/users/%2E%2e",
      "/users/.%2E/x",
      "/users/%2e./x",
      "/a/./b",
      "/a/%2e/b",
      "/.",
      "/..",
      "/a\\b",
      "/users/..\\posts",
      "/a/..#frag",
      "http://h/a/../b",
      "https://h:8080/%2e%2e",
      "/vault<tag>",
      '/a"b',
      "/a^b",
      "/a`b",
      "/a{b}",
      "/a b",
      "/a\tb",
      "/a\u007fb",
      "/caf\u00e9",
      "http://h/a<b>",
    ]) {
      expect([target, needsResolving(target)]).toEqual([target, true])
    }
  })

  test("agrees with a search for each rewritten form", () => {
    const rewritten =
      /\\|\/(?:\.|%2e){1,2}(?:[/?#]|$)|^[^?#]*[^!#$%&'()*+,\-./0-9:;=?@A-Z[\\\]_a-z|~]/i
    const disagreements: string[] = []
    const check = (target: string) => {
      if (needsResolving(target) !== rewritten.test(target)) disagreements.push(target)
    }
    for (let code = 0; code <= 0xffff; code++) {
      const char = String.fromCharCode(code)
      for (const [head, tail] of [
        ["/", ""],
        ["/a", "b"],
        ["/.", ""],
        ["/..", "x"],
        ["/?q=", ""],
        ["/#", ""],
        ["", "/"],
      ] as const)
        check(head + char + tail)
    }
    const atoms = ["/", ".", "..", "%", "%2e", "%2E", "2", "e", "\\", "?", "#", "a", " ", "<", "é"]
    let seed = 7
    const next = (bound: number) => {
      seed = Math.imul(seed, 48271) >>> 0 || 1
      return (seed >>> 8) % bound
    }
    for (let round = 0; round < 200_000; round++) {
      let target = next(2) === 0 ? "" : "http://h"
      for (let part = next(14); part > 0; part--) target += atoms[next(atoms.length)]
      check(target)
    }
    for (const long of [
      "/a".repeat(200_000),
      `/?${"/a".repeat(200_000)}`,
      `/${"a".repeat(1_000_000)}/..`,
      `/?${"a/".repeat(200_000)}\\`,
    ])
      check(long)
    expect(disagreements.slice(0, 5)).toEqual([])
  })

  test("leaves every other path alone", () => {
    for (const target of [
      "/",
      "/users/7",
      "/.well-known/x",
      "/a/.b",
      "/a/b.",
      "/a/...",
      "/a/..b",
      "/a/%2ex",
      "/a/%2e%2e%2fx",
      "/a%2fb",
      "/search?q=a%20b",
      "/search?q=<b>{x}",
      "/a#<b>",
      "/a|b[c]",
      "/a%3Cb%3E",
      "http://h",
      "*",
    ]) {
      expect([target, needsResolving(target)]).toEqual([target, false])
    }
  })

  test("a character the parser encodes in a path is encoded, not left for the router", () => {
    expect(resolveDotSegments("/vault<tag>?q=<x>")).toBe("/vault%3Ctag%3E?q=%3Cx%3E")
    expect(resolveDotSegments('/a^b`c{d}"e')).toBe("/a%5Eb%60c%7Bd%7D%22e")
    expect(resolveDotSegments("/caf\u00e9")).toBe("/caf%C3%A9")
  })

  test("may flag a query that looks like a segment, which resolving leaves as it is", () => {
    for (const target of ["/search?q=/../x", "/a?x=\\", "/a?x=/.", "http://h/?a=/.."]) {
      expect(resolveDotSegments(target)).toBe(target)
    }
  })

  test("flags every generated target the WHATWG parser would rewrite", () => {
    // Deterministic generator, so a failure names a target that can be replayed.
    let state = 0x1d0751
    const random = (bound: number): number => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return (((t ^ (t >>> 14)) >>> 0) % bound) | 0
    }
    // Every piece is text the parser keeps as written unless it is (part of) a dot segment or a
    // character it percent-encodes in a path.
    const pieces = [
      "a",
      "7",
      ".",
      "..",
      "...",
      "%2e",
      "%2E",
      ".%2e",
      "%2e%2E",
      ".a",
      "a.",
      "%2f",
      "\\",
      "<b>",
      "^",
      "`",
      "{}",
      '"',
      "\u00e9",
    ]
    for (let round = 0; round < 5000; round++) {
      const segments: string[] = []
      const depth = 1 + random(4)
      for (let d = 0; d < depth; d++) {
        let segment = pieces[random(pieces.length)]!
        if (random(4) === 0) segment += pieces[random(pieces.length)]!
        segments.push(segment)
      }
      const path = `/${segments.join("/")}`
      const target = random(3) === 0 ? `${path}?q=/../x` : path
      const parsed = new URL(`http://localhost${target}`)
      if (!needsResolving(target)) expect([target, parsed.pathname]).toEqual([target, path])
      expect([target, resolveDotSegments(target)]).toEqual([
        target,
        parsed.pathname + parsed.search,
      ])
    }
  })
})

describe("resolveDotSegments", () => {
  test("resolves an origin-form target and keeps it origin-form", () => {
    expect(resolveDotSegments("/users/../posts?x=/../y")).toBe("/posts?x=/../y")
    expect(resolveDotSegments("/users/%2E%2e\\posts")).toBe("/posts")
    expect(resolveDotSegments("/a/./b/.")).toBe("/a/b/")
    expect(resolveDotSegments("/..")).toBe("/")
  })

  test("keeps a leading `//` a path on this origin", () => {
    expect(resolveDotSegments("//evil.example/../x")).toBe("//x")
  })

  test("resolves an absolute target and keeps it absolute", () => {
    expect(resolveDotSegments("http://h/a/../b?c")).toBe("http://h/b?c")
  })

  test("returns a target with no path as it arrived", () => {
    expect(resolveDotSegments("*\\..")).toBe("*\\..")
  })
})
