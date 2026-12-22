import { describe, expect, test } from "bun:test"
import { createServer } from "node:net"
import fc from "fast-check"
import { createDifferentialApp, INTERNAL_SENTINEL } from "./fixtures/runtime-differential/app.ts"
import {
  type Case,
  caseArbitrary,
  parseCase,
  parseWsCase,
  wsCaseArbitrary,
} from "./runtime-differential/arbitraries.ts"
import type { LaneName } from "./runtime-differential/lanes.ts"
import { canonical, judge, unknownStderr } from "./runtime-differential/oracle.ts"
import {
  encodeRequest,
  exchange,
  type Outcome,
  parseResponse,
  toRequest,
  type WireRequest,
} from "./runtime-differential/wire.ts"
import {
  runWsCase,
  type WsCase,
  type WsEvent,
  type WsOutcome,
  type WsStep,
} from "./runtime-differential/ws.ts"
import { judgeWs } from "./runtime-differential/ws-oracle.ts"

const text = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes)
const bytes = (value: string) => new TextEncoder().encode(value)
const get = (
  target: string,
  headers: [string, string][] = [["Host", "127.0.0.1"]],
): WireRequest => ({
  method: "GET",
  target,
  headers,
  body: "",
  framing: { kind: "none" },
})
const response = (status: number, body = "", headers: [string, string][] = []): Outcome => ({
  kind: "response",
  status,
  headers: [["x-differential", "1"], ...headers],
  body: bytes(body),
})
const caseOf = (
  request: WireRequest,
  route: Case["route"] = "root",
  refusable: string[] = [],
): Case => ({
  route,
  request,
  refusable,
})

describe("encodeRequest", () => {
  test("frames the body as declared and always asks to close", () => {
    const post = { ...get("/x"), method: "POST", body: "héllo" }
    expect(text(encodeRequest({ ...post, framing: { kind: "length" } }))).toBe(
      "POST /x HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 6\r\nConnection: close\r\n\r\nhÃ©llo",
    )
    expect(text(encodeRequest({ ...post, framing: { kind: "chunked" } }))).toEndWith(
      "Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n6\r\nhÃ©llo\r\n0\r\n\r\n",
    )
    expect(text(encodeRequest({ ...post, framing: { kind: "declared", value: "1e3" } }))).toContain(
      "Content-Length: 1e3\r\n",
    )
  })
})

describe("parseResponse", () => {
  test("reads a Content-Length body, a chunked body and a bodiless HEAD", () => {
    const sized = parseResponse(
      bytes("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nX-A: b\r\n\r\nhiEXTRA"),
      "GET",
      false,
    )
    expect(sized).toEqual({
      kind: "complete",
      response: {
        status: 200,
        headers: [
          ["content-length", "2"],
          ["x-a", "b"],
        ],
        body: bytes("hi"),
      },
    })
    const chunked = parseResponse(
      bytes("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nab\r\n1\r\nc\r\n0\r\n\r\n"),
      "GET",
      false,
    )
    expect(chunked.kind === "complete" && text(chunked.response.body)).toBe("abc")
    expect(
      parseResponse(bytes("HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n"), "HEAD", false).kind,
    ).toBe("complete")
  })

  test("waits for more bytes until the server closes, then reads what came", () => {
    const partial = bytes("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab")
    expect(parseResponse(partial, "GET", false)).toEqual({ kind: "incomplete" })
    expect(parseResponse(partial, "GET", true)).toEqual({
      kind: "malformed",
      reason: "truncated body",
    })
    const unframed = parseResponse(bytes("HTTP/1.1 200 OK\r\n\r\nall of it"), "GET", true)
    expect(unframed.kind === "complete" && text(unframed.response.body)).toBe("all of it")
  })

  test("skips an interim 100 Continue, and one alone is no answer", () => {
    const final = parseResponse(
      bytes("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n"),
      "POST",
      false,
    )
    expect(final.kind === "complete" && final.response.status).toBe(204)
    expect(parseResponse(bytes("HTTP/1.1 100 Continue\r\n\r\n"), "POST", true)).toEqual({
      kind: "interim-only",
    })
    expect(parseResponse(bytes("garbage\r\n\r\n"), "GET", true).kind).toBe("malformed")
  })
})

describe("exchange", () => {
  test("a server that never answers is a timeout, not a hung harness", async () => {
    const silent = createServer(() => {})
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve))
    const address = silent.address()
    if (address === null || typeof address === "string") throw new Error("no TCP address")
    const port = address.port
    try {
      expect(await exchange(port, get("/"), 50)).toEqual({ kind: "timeout", received: 0 })
    } finally {
      silent.close()
    }
  })

  test("a port nobody listens on is a closed connection once every attempt is refused", async () => {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
    const address = probe.address()
    if (address === null || typeof address === "string") throw new Error("no TCP address")
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    expect(await exchange(address.port, get("/"), 5_000)).toEqual({
      kind: "closed",
      detail: "ECONNREFUSED",
    })
  })

  test("reads a real answer off the socket", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("ok", { status: 201 }),
    })
    try {
      if (server.port === undefined) throw new Error("no port")
      const outcome = await exchange(server.port, get("/"), 5_000)
      expect(outcome.kind === "response" && [outcome.status, text(outcome.body)]).toEqual([
        201,
        "ok",
      ])
    } finally {
      server.stop(true)
    }
  })
})

describe("toRequest", () => {
  test("sits out what only a socket can carry", () => {
    expect(toRequest({ ...get("/"), framing: { kind: "declared", value: "3" } })).toBe(
      "declared length differs from the body",
    )
    expect(toRequest(get("/café"))).toBe("target has bytes a URL would re-encode")
    expect(
      toRequest(
        get("/", [
          ["Host", "a"],
          ["Host", "b"],
        ]),
      ),
    ).toBe("not exactly one Host")
    expect(toRequest(get("/", [["Host", "x/users/7#"]]))).toBe("Host is not an authority")
  })

  test("keeps `//` a path and a header value its wire bytes", () => {
    const built = toRequest(
      get("//files/a", [
        ["Host", "127.0.0.1"],
        ["x-caller", "café"],
      ]),
    )
    if (typeof built === "string") throw new Error(built)
    expect(new URL(built.url).pathname).toBe("//files/a")
    expect(built.headers.get("x-caller")).toBe("cafÃ©")
  })

  test("builds absolute-form requests on the Host authority used by socket lanes", () => {
    const built = toRequest(get("http://127.0.0.1/pages/form", [["Host", "example.com"]]))
    if (typeof built === "string") throw new Error(built)
    expect(new URL(built.url).host).toBe("example.com")
    expect(new URL(built.url).pathname).toBe("/pages/form")
  })
})

describe("judge", () => {
  const all = (outcome: Outcome) =>
    new Map<LaneName, Outcome>([
      ["bun-serve", outcome],
      ["node", outcome],
      ["deno", outcome],
    ])

  test("agreeing lanes pass; transport headers are not part of the answer", () => {
    const withDate = response(200, "{}", [
      ["date", "Mon"],
      ["connection", "close"],
    ])
    expect(canonical(withDate)).toBe(canonical(response(200, "{}")))
    expect(judge(caseOf(get("/")), all(response(200, "{}"))).violations).toEqual([])
  })

  test("a 5xx to client input, a leak and a disagreement are each a violation", () => {
    const fault = judge(caseOf(get("/")), all(response(500)))
    expect(fault.violations.map((violation) => violation.signature)).toEqual([
      "server-error root 500 [bun-serve,node,deno]",
    ])
    expect(judge(caseOf(get("/error/throw"), "errorThrow"), all(response(500))).violations).toEqual(
      [],
    )
    const leaked = judge(
      caseOf(get("/")),
      all(response(200, `boom ${INTERNAL_SENTINEL} at run (/srv/app.ts:3:1)`)),
    )
    expect(leaked.violations.map((violation) => violation.signature.split(" ")[2])).toEqual([
      "sentinel",
      "stack-frame",
      "file-path",
      "source-location",
    ])
    const differing = new Map<LaneName, Outcome>([
      ["bun-serve", response(200, "a")],
      ["node", response(200, "b")],
    ])
    expect(judge(caseOf(get("/")), differing).violations[0]?.signature).toBe(
      "difference root bun-serve=200* node=200*",
    )
  })

  test("what the request carried in is no leak", () => {
    const echoed = judge(
      caseOf(get("/files/node_modules/a.ts:1")),
      all(response(200, '{"rest":"node_modules/a.ts:1"}')),
    )
    expect(echoed.violations).toEqual([])
  })

  test("a refusal by a runtime's own parser is excused only when every lane that took it agrees", () => {
    const refusable = caseOf(get("/"), "root", ["method outside llhttp"])
    const refusedOnce = new Map<LaneName, Outcome>([
      ["bun-serve", { kind: "closed", detail: "end" }],
      ["node", response(400)],
      ["deno", response(405, "{}")],
    ])
    expect(judge(refusable, refusedOnce)).toEqual({ violations: [], excusedBy: ["parser-refusal"] })
    const split = new Map<LaneName, Outcome>([
      ...refusedOnce,
      ["deno", response(200, "{}")],
      ["bun-fetch", response(200, "[]")],
    ])
    expect(judge(refusable, split).violations[0]?.kind).toBe("difference")
  })

  test("only Bun.serve's unmarked empty 501 for an unknown method is a parser refusal", () => {
    const unknown = caseOf({ ...get("/"), method: "Get" }, "root", ["method outside llhttp"])
    const refusal: Outcome = { kind: "response", status: 501, headers: [], body: bytes("") }
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-serve", refusal],
      ["bun-fetch", response(200)],
    ])
    expect(judge(unknown, outcomes)).toEqual({ violations: [], excusedBy: ["parser-refusal"] })
    expect(judge(caseOf(get("/")), outcomes).violations[0]?.kind).toBe("server-error")
    expect(judge(unknown, new Map([["node", refusal]])).violations[0]?.kind).toBe("server-error")
    outcomes.set("bun-serve", response(501))
    expect(judge(unknown, outcomes).violations[0]?.kind).toBe("server-error")
    outcomes.set("bun-serve", { ...refusal, body: bytes("unexpected") })
    expect(judge(unknown, outcomes).violations[0]?.kind).toBe("server-error")
  })

  test("an answer without the app's mark is the wrangler front's, held to nothing", () => {
    const front: Outcome = {
      kind: "response",
      status: 500,
      headers: [],
      body: bytes("at x (/a.ts:1)"),
    }
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-serve", response(200, "{}")],
      ["workerd", front],
    ])
    expect(judge(caseOf(get("/")), outcomes)).toEqual({
      violations: [],
      excusedBy: ["U2 workerd-front-answer"],
    })
    const deno500 = new Map<LaneName, Outcome>([...outcomes, ["deno", response(500)]])
    expect(
      judge(caseOf(get("/")), deno500).violations.map((violation) => violation.signature),
    ).toEqual(["server-error root 500 [deno]", "difference root bun-serve=200 deno=500"])
  })

  test("a documented spelling is rewritten before lanes are compared", () => {
    const json = (type: string) => response(200, "{}", [["content-type", type]])
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-serve", json("application/json;charset=utf-8")],
      ["node", json("application/json")],
    ])
    expect(judge(caseOf(get("/")), outcomes)).toEqual({
      violations: [],
      excusedBy: ["json-content-type-is-the-runtimes"],
    })
  })

  test("raw backslash normalization by workerd is a narrow open finding", () => {
    const request = {
      ...get("/dav/a;b=c/..\\/../0"),
      method: "PROPFIND",
    }
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-fetch", response(200, '{"path":"0"}')],
      ["bun-serve", response(200, '{"path":"0"}')],
      ["node", response(200, '{"path":"0"}')],
      ["deno", response(200, '{"path":"0"}')],
      ["workerd", response(200, '{"path":"a;b=c/0"}')],
    ])
    expect(judge(caseOf(request, "dav"), outcomes)).toEqual({
      violations: [],
      excusedBy: ["U19 workerd-normalizes-raw-backslashes"],
    })
  })

  test("raw backslash waiver keeps unrelated workerd differences visible", () => {
    const request = {
      ...get("/dav/a;b=c/..\\/../0"),
      method: "PROPFIND",
    }
    const references = [
      ["bun-fetch", response(200, '{"path":"0"}')],
      ["bun-serve", response(200, '{"path":"0"}')],
      ["node", response(200, '{"path":"0"}')],
      ["deno", response(200, '{"path":"0"}')],
    ] as const
    const workerdOutcomes = [
      response(404, '{"path":"a;b=c/0"}'),
      response(200, '{"path":"a;b=c/0"}', [["x-extra", "1"]]),
      response(200, '{"path":"a;b=c/0","extra":true}'),
    ]
    for (const workerd of workerdOutcomes) {
      const result = judge(
        caseOf(request, "dav"),
        new Map<LaneName, Outcome>([...references, ["workerd", workerd]]),
      )
      expect(result.violations).toHaveLength(1)
      expect(result.violations[0]?.kind).toBe("difference")
      expect(result.excusedBy).not.toContain("U19 workerd-normalizes-raw-backslashes")
    }
  })

  test("an absolute-form Host mismatch excuses differing 4xx refusals", () => {
    const request = {
      ...get("http://127.0.0.1/pages/form", [["Host", "example.com"]]),
      method: "POST",
    }
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-fetch", response(403, "forbidden")],
      ["bun-serve", response(403, "forbidden")],
      ["node", response(403, "forbidden")],
      ["deno", response(400, '{"ok":false,"error":"invalid_form"}')],
    ])
    expect(judge(caseOf(request, "pageForm"), outcomes)).toEqual({
      violations: [],
      excusedBy: ["absolute-form authority differs from Host"],
    })
  })

  test("an absolute-form Host mismatch excuses a page that spells the request's authority", () => {
    const request = get("http://127.0.0.1/pages/meta/%20", [["Host", "[::1]"]])
    const page = (authority: string) =>
      response(200, `<link rel="canonical" href="http://${authority}/pages/meta/ ">`, [
        ["content-type", "text/html; charset=utf-8"],
      ])
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-fetch", page("[::1]")],
      ["bun-serve", page("[::1]")],
      ["node", page("[::1]")],
      ["deno", page("127.0.0.1")],
    ])
    expect(judge(caseOf(request, "pageMeta"), outcomes)).toEqual({
      violations: [],
      excusedBy: ["absolute-form authority differs from Host"],
    })
  })

  test("the authority excuse leaves every other difference in the page standing", () => {
    const request = get("http://127.0.0.1/pages/meta/%20", [["Host", "[::1]"]])
    const page = (authority: string, title: string) =>
      response(200, `<title>${title}</title><a href="http://${authority}/x">`, [
        ["content-type", "text/html; charset=utf-8"],
      ])
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-fetch", page("[::1]", "Post")],
      ["deno", page("127.0.0.1", "Other")],
    ])
    expect(judge(caseOf(request, "pageMeta"), outcomes).violations).toHaveLength(1)
  })

  test("the authority excuse covers URL authorities only, not the same text elsewhere", () => {
    const request = get("http://127.0.0.1/pages/meta/a", [["Host", "[::1]"]])
    const page = (title: string) =>
      response(200, `<title>${title}</title>`, [["content-type", "text/html; charset=utf-8"]])
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-fetch", page("127.0.0.1")],
      ["deno", page("[::1]")],
    ])
    expect(judge(caseOf(request, "pageMeta"), outcomes).violations).toHaveLength(1)
  })

  test("authorities where one starts with the other are masked whole, in any case", () => {
    const page = (authority: string) =>
      response(200, `<link href="http://${authority}/x"><a href="http://${authority}/y">`, [
        ["content-type", "text/html; charset=utf-8"],
      ])
    for (const [target, host, hostPage, targetPage] of [
      ["http://127.0.0.1/pages/meta/a", "127.0.0.1:8080", "127.0.0.1:8080", "127.0.0.1"],
      ["http://example.com/pages/meta/a", "example.com:8080", "example.com:8080", "example.com"],
      ["http://EXAMPLE.COM/pages/meta/a", "other.test", "other.test", "example.com"],
    ] as const) {
      const outcomes = new Map<LaneName, Outcome>([
        ["bun-fetch", page(hostPage)],
        ["node", page(hostPage)],
        ["deno", page(targetPage)],
      ])
      expect(judge(caseOf(get(target, [["Host", host]]), "pageMeta"), outcomes)).toEqual({
        violations: [],
        excusedBy: ["absolute-form authority differs from Host"],
      })
    }
  })

  test("without a conflicting authority a differing origin is a difference", () => {
    const request = get("/pages/meta/a", [["Host", "127.0.0.1"]])
    const page = (authority: string) =>
      response(200, `<a href="http://${authority}/x">`, [
        ["content-type", "text/html; charset=utf-8"],
      ])
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-fetch", page("[::1]")],
      ["deno", page("127.0.0.1")],
    ])
    expect(judge(caseOf(request, "pageMeta"), outcomes).violations).toHaveLength(1)
  })

  test("form pages that differ only in what the action read wait on W2, and nothing else does", () => {
    const page = (saved: string, heading = "form") =>
      response(200, `<h1>${heading}</h1><p class="saved">${saved}</p>`, [
        ["content-type", "text/html; charset=utf-8"],
      ])
    const form = caseOf({ ...get("/pages/form"), method: "POST" }, "pageForm")
    const read = new Map<LaneName, Outcome>([
      ["bun-serve", page("[[&quot;f&quot;,{&quot;type&quot;:&quot;text/plain&quot;}]]")],
      ["deno", page("[[&quot;f&quot;,{&quot;type&quot;:&quot;&quot;}]]")],
      ["workerd", response(400, '{"error":"invalid_form"}')],
    ])
    expect(judge(form, read)).toEqual({
      violations: [],
      excusedBy: ["W2 runtime-form-parsers-differ"],
    })
    const elsewhere = new Map<LaneName, Outcome>([...read, ["deno", page("[]", "other")]])
    expect(judge(form, elsewhere).violations[0]?.kind).toBe("difference")
    const otherRoute = caseOf(get("/pages"), "pageHome")
    expect(judge(otherRoute, read).violations[0]?.kind).toBe("difference")
  })

  test("a repeated header with an empty member waits on U6 only where Deno alone differs", () => {
    const repeated = caseOf(
      get("/whoami", [
        ["Host", "127.0.0.1"],
        ["x-count", ""],
        ["x-count", "1"],
      ]),
    )
    const dropped = new Map<LaneName, Outcome>([
      ["bun-serve", response(422, "{}")],
      ["node", response(422, "{}")],
      ["deno", response(200, '{"count":1}')],
    ])
    expect(judge(repeated, dropped)).toEqual({
      violations: [],
      excusedBy: ["U6 repeated-header-empty-member"],
    })
    const split = new Map<LaneName, Outcome>([...dropped, ["node", response(400, "{}")]])
    expect(judge(repeated, split).violations[0]?.kind).toBe("difference")
  })

  test("a leading empty Content-Type member waits on U18 only where workerd differs, with or without Deno", () => {
    const repeated = caseOf({
      ...get("/items/-", [
        ["Host", "127.0.0.1"],
        ["Content-Type", ""],
        ["Content-Type", "application/json"],
      ]),
      method: "PATCH",
    })
    const refused = response(415, '{"ok":false,"error":"unsupported_media_type"}')
    const read = new Map<LaneName, Outcome>([
      ["bun-serve", refused],
      ["node", refused],
      ["workerd", response(200, '{"id":"-","qty":0}')],
    ])
    expect(judge(repeated, read)).toEqual({
      violations: [],
      excusedBy: ["U18 workerd-drops-leading-empty-content-type"],
    })
    const split = new Map<LaneName, Outcome>([...read, ["node", response(400, "{}")]])
    expect(judge(repeated, split).violations[0]?.kind).toBe("difference")

    // A dot segment in the target makes core rebuild Deno's request, which drops the empty member too.
    const asJson = response(200, '{"id":"-","qty":0}')
    const denoJoins = new Map<LaneName, Outcome>([...read, ["deno", asJson]])
    expect(judge(repeated, denoJoins)).toEqual({
      violations: [],
      excusedBy: ["U18 workerd-drops-leading-empty-content-type"],
    })
    const apart = new Map<LaneName, Outcome>([...denoJoins, ["deno", response(409, "{}")]])
    expect(judge(repeated, apart).violations[0]?.kind).toBe("difference")
    const denoAlone = new Map<LaneName, Outcome>([...read, ["workerd", refused], ["deno", asJson]])
    // Deno alone is U6's, not U18's.
    expect(judge(repeated, denoAlone).excusedBy).toEqual(["U6 repeated-header-empty-member"])
  })

  test("an exposed open finding is reported instead of excused", () => {
    const echoed = caseOf(
      get("/whoami", [
        ["Host", "127.0.0.1"],
        ["x-caller", "café"],
      ]),
    )
    const outcomes = new Map<LaneName, Outcome>([
      ["bun-serve", response(200, '{"caller":"cafÃ©"}')],
      ["deno", response(200, '{"caller":"cafÃ©"}')],
      ["workerd", response(200, '{"caller":"café"}')],
    ])
    expect(judge(echoed, outcomes).excusedBy).toEqual(["U5 workerd-decodes-header-bytes-as-utf8"])
    expect(judge(echoed, outcomes, new Set(["U5"])).violations[0]?.kind).toBe("difference")
  })

  test("two single-lane quirks in one case wait together, only where the other lanes agree", () => {
    const both = caseOf(
      get("/whoami", [
        ["Host", "127.0.0.1"],
        ["x-caller", ""],
        ["x-caller", "café"],
      ]),
    )
    const joined = response(200, '{"caller":", cafÃ©"}')
    const threeWays = new Map<LaneName, Outcome>([
      ["bun-serve", joined],
      ["node", joined],
      ["deno", response(200, '{"caller":"cafÃ©"}')],
      ["workerd", response(200, '{"caller":", café"}')],
    ])
    expect(judge(both, threeWays)).toEqual({
      violations: [],
      excusedBy: ["U5 workerd-decodes-header-bytes-as-utf8", "U6 repeated-header-empty-member"],
    })
    const apart = new Map<LaneName, Outcome>([...threeWays, ["node", response(400, "{}")]])
    expect(judge(both, apart).violations[0]?.kind).toBe("difference")
    for (const exposed of ["U5", "U6"]) {
      expect(judge(both, threeWays, new Set([exposed])).violations[0]?.kind).toBe("difference")
    }
    // One quirk's request does not excuse the other lane.
    const onlyEmpty = caseOf(
      get("/whoami", [
        ["Host", "127.0.0.1"],
        ["x-caller", ""],
        ["x-caller", "cafe"],
      ]),
    )
    expect(judge(onlyEmpty, threeWays).violations[0]?.kind).toBe("difference")
  })

  test("a composite excuse leaves an exposed finding's lane reported unless that lane answers as the rest do", () => {
    const echoed = caseOf(
      get("/whoami", [
        ["Host", "127.0.0.1"],
        ["x-caller", ""],
        ["x-caller", "café "],
      ]),
    )
    const joined = response(200, '{"caller":", cafÃ© "}')
    const threeWays = new Map<LaneName, Outcome>([
      ["bun-serve", joined],
      ["node", joined],
      ["deno", response(200, '{"caller":"cafÃ© "}')],
      ["workerd", response(200, '{"caller":", café "}')],
    ])
    expect(judge(echoed, threeWays).violations).toEqual([])
    const reported = judge(echoed, threeWays, new Set(["U5"]))
    expect(reported.violations[0]?.kind).toBe("difference")
    expect(reported.excusedBy).not.toContain("U6 repeated-header-empty-member")

    // Deno alone differs and workerd answers as Bun and Node do: U6's own excuse still holds.
    const denoOnly = new Map<LaneName, Outcome>([...threeWays, ["workerd", joined]])
    expect(judge(echoed, denoOnly, new Set(["U5"]))).toEqual({
      violations: [],
      excusedBy: ["U6 repeated-header-empty-member"],
    })
  })

  test("a workerd wait on a short body waits on U4 as a hang and as a difference", () => {
    const short = caseOf(get("/pages/form"), "pageForm", ["body shorter than its framing"])
    const page = response(200, "null")
    const waited = new Map<LaneName, Outcome>([
      ["bun-serve", page],
      ["node", page],
      ["workerd", { kind: "timeout", received: 0 }],
    ])
    expect(judge(short, waited)).toEqual({
      violations: [],
      excusedBy: ["U4 workerd-waits-after-early-eof"],
    })
    const apart = new Map<LaneName, Outcome>([...waited, ["node", response(200, "other")]])
    expect(judge(short, apart).violations.map((violation) => violation.kind)).toEqual([
      "difference",
    ])
    expect(
      judge(caseOf(get("/pages/form"), "pageForm"), waited).violations.map(
        (violation) => violation.kind,
      ),
    ).toEqual(["hang", "difference"])
  })
})

test("known stderr entries are matched as whole entries, with what follows them", () => {
  const log =
    "\x1b[31m✘ [ERROR] Failed to drain the unused request body. Error: Network connection lost.\x1b[0m\n    at drainBody (x.ts:1)\n  }\nsomething new\n"
  expect(unknownStderr("workerd", log)).toEqual({
    rest: "something new",
    known: ["U8 wrangler-proxy-log"],
  })
  expect(unknownStderr("node", log).rest).toContain("Failed to drain")
})

test("workerd input checks, including redacted errors, are known; a Worker exception is not", () => {
  const stack = "  stack: /node_modules/@cloudflare/workerd-linux-64/bin/workerd@33cce47"
  const log = [
    "✘ [ERROR] Uncaught exception: workerd/api/global-scope.c++:265: failed: remote.jsg.Error: Handler does not export a connect() function.",
    stack,
    "✘ [ERROR] e = kj/compat/http.c++:3987: failed: expected reason.size() == 0 [123 == 0]; WebSocket close code 1005 cannot have a reason",
    stack,
    "✘ [ERROR] Uncaught exception: kj/compat/http.c++:3987: failed: remote.worker_do_not_log; Request failed due to internal error",
    "✘ [ERROR] Uncaught exception: kj/compat/url.c++:453: failed: invalid hostname when stringifying URL; host = ü.example",
    "✘ [ERROR] e = kj/compat/http.c++:2311: failed: invalid HTTP chunk size; text = preamble",
    "✘ [ERROR] Uncaught exception: workerd/jsg/_virtual_includes/iterator/workerd/jsg/value.h:1520: failed: remote.jsg.TypeError: Invalid URL string.",
    "✘ [ERROR] Uncaught Error: internal error; reference = amaijbcvjibgefs9f95dfubo",
    "✘ [ERROR] Uncaught TypeError: Cannot read properties of undefined (reading 'x')",
    "    at handler (worker.js:10:3)",
    "",
  ].join("\n")
  expect(unknownStderr("workerd", log)).toEqual({
    rest: "✘ [ERROR] Uncaught TypeError: Cannot read properties of undefined (reading 'x')\n    at handler (worker.js:10:3)",
    known: ["U17 workerd-logs-refused-input"],
  })
  expect(unknownStderr("workerd", "✘ [ERROR] Uncaught Error: internal error")).toEqual({
    rest: "✘ [ERROR] Uncaught Error: internal error",
    known: [],
  })
  expect(
    unknownStderr(
      "workerd",
      "✘ [ERROR] Uncaught Error: internal error; reference = amaijbcvjibgefs9f95dfubo\n    at handler (worker.js:10:3)\n",
    ),
  ).toEqual({ rest: "", known: ["U17 workerd-logs-refused-input"] })
  expect(
    unknownStderr("workerd", "✘ [ERROR] Uncaught Error: internal error; reference = abc extra")
      .known,
  ).toEqual([])
})

test("a seed generates the same cases, each with the reasons a parser may refuse it", () => {
  const first = fc.sample(caseArbitrary, { seed: 7, numRuns: 50 })
  expect(fc.sample(caseArbitrary, { seed: 7, numRuns: 50 })).toEqual(first)
  for (const generated of first) {
    expect(generated.request.headers.filter(([name]) => name === "Connection")).toEqual([])
    if (/[^\x21-\x7e]/.test(generated.request.target))
      expect(generated.refusable).toContain("target bytes")
  }
})

test("a printed case replays as the same case, and anything else is refused", () => {
  for (const generated of fc.sample(caseArbitrary, { seed: 11, numRuns: 50 }))
    expect(parseCase(JSON.stringify(generated))).toEqual(generated)
  expect(() => parseCase('{"route":"nowhere","request":{},"refusable":[]}')).toThrow(
    "unknown route",
  )
  expect(() =>
    parseCase(JSON.stringify({ ...caseOf(get("/")), request: { ...get("/"), framing: {} } })),
  ).toThrow("not a framing")
})

describe("judgeWs", () => {
  const wsCase = (steps: WsStep[], route: WsCase["route"] = "echo"): WsCase => ({
    kind: "ws",
    route,
    path: route === "guarded" ? "/ws/guarded" : "/ws/echo",
    headers: route === "guarded" ? [["x-ws-token", "throw"]] : [],
    steps,
    peers: 0,
  })
  const opened = (upgrade = "websocket"): WsEvent => ({
    kind: "open",
    headers: [
      ["upgrade", upgrade],
      ["connection", "Upgrade"],
      ["sec-websocket-accept", "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="],
      ["date", "Mon"],
    ],
  })
  const said = (value: string): WsEvent => ({ kind: "text", bytes: bytes(value) })
  const closed = (code: number, reason = ""): WsEvent => ({
    kind: "close",
    bytes: Uint8Array.of(code >> 8, code & 0xff, ...bytes(reason)),
  })
  const lanes = (...sessions: [LaneName, WsEvent[]][]) =>
    new Map<LaneName, WsOutcome>(sessions.map(([lane, events]) => [lane, { sockets: [events] }]))
  const hi = wsCase([{ kind: "text", text: "hi" }])

  test("agreeing sessions pass; the handshake tokens compare without case", () => {
    const outcomes = lanes(
      ["bun-serve", [opened(), said("hi"), closed(1000)]],
      ["node", [opened("WebSocket"), said("hi"), closed(1000)]],
    )
    expect(judgeWs(hi, outcomes)).toEqual({ violations: [], excusedBy: [] })
  })

  test("a different frame is a difference, and the sentinel in a frame a leak", () => {
    const differing = lanes(
      ["bun-serve", [opened(), said("hi"), closed(1000)]],
      ["deno", [opened(), said("hi"), closed(1000, "bye")]],
    )
    expect(judgeWs(hi, differing).violations.map((violation) => violation.kind)).toEqual([
      "difference",
    ])
    const leaked = lanes(["node", [opened(), said(`boom ${INTERNAL_SENTINEL}`)]])
    expect(judgeWs(hi, leaked).violations.map((violation) => violation.signature)).toEqual([
      "leak ws:echo sentinel [node]",
    ])
  })

  test("a refused handshake is a server error unless the guard throws by design", () => {
    const refused: WsEvent = { kind: "refused", status: 500, headers: [], body: bytes("{}") }
    expect(judgeWs(wsCase([], "guarded"), lanes(["node", [refused]])).violations).toEqual([])
    expect(judgeWs(hi, lanes(["node", [refused]])).violations[0]?.signature).toBe(
      "server-error ws:echo 500 [node]",
    )
  })

  test("a close without a code that is 1000 on one runtime and empty on another is a difference", () => {
    const noCode = wsCase([{ kind: "text", text: "close::" }])
    const empty: WsEvent = { kind: "close", bytes: new Uint8Array(0) }
    const outcomes = lanes(["bun-serve", [opened(), closed(1000)]], ["node", [opened(), empty]])
    const judged = judgeWs(noCode, outcomes)
    expect(judged.violations[0]?.kind).toBe("difference")
    expect(judged.excusedBy).toEqual([])
  })

  test("after a forbidden frame or a message over the cap, each runtime closes its own way", () => {
    const failed = wsCase([{ kind: "unmasked" }])
    const forbidden: WsEvent = { kind: "violation", step: "unmasked" }
    expect(
      judgeWs(
        failed,
        lanes(
          ["node", [opened(), forbidden, closed(1002)]],
          ["deno", [opened(), forbidden, said("x")]],
        ),
      ).violations,
    ).toEqual([])
    const big = wsCase([{ kind: "binary", size: 5000 }])
    const over: WsEvent = { kind: "oversize" }
    expect(
      judgeWs(
        big,
        lanes(
          ["bun-serve", [opened(), over, { kind: "end" }]],
          ["node", [opened(), over, closed(1009)]],
        ),
      ).violations,
    ).toEqual([])
  })
})

test("a session goes over a real socket, and the watcher hears the server's close", async () => {
  const running = createDifferentialApp().listen(0, { hostname: "127.0.0.1" })
  try {
    const outcome = await runWsCase(
      running.port,
      wsCase([
        { kind: "fragments", parts: ["a", "b"] },
        { kind: "binary", size: 3 },
        { kind: "text", text: "close:999:" },
        { kind: "text", text: "close:4000:bye" },
      ]),
      5000,
    )
    const shown = outcome.sockets.map((events) => events.map(eventText))
    expect(shown).toEqual([
      ["open", "text ab", "binary 0,1,2", "text refused:range", "close 4000 bye"],
      ["open", "text joined", "text closed:4000:bye", "close 1000 done"],
    ])
  } finally {
    running.stop(true)
  }

  function wsCase(steps: WsStep[]): WsCase {
    return { kind: "ws", route: "echo", path: "/ws/echo", headers: [], steps, peers: 0 }
  }
  function eventText(event: WsEvent): string {
    if (event.kind === "text") return `text ${new TextDecoder().decode(event.bytes)}`
    if (event.kind === "binary") return `binary ${event.bytes.join(",")}`
    if (event.kind === "close") {
      const reason = new TextDecoder().decode(event.bytes.subarray(2))
      return `close ${((event.bytes[0] ?? 0) << 8) | (event.bytes[1] ?? 0)} ${reason}`
    }
    return event.kind
  }
})

test("a seeded WebSocket case replays as the same case, and anything else is refused", () => {
  const sampled = fc.sample(wsCaseArbitrary, { seed: 3, numRuns: 50 })
  expect(fc.sample(wsCaseArbitrary, { seed: 3, numRuns: 50 })).toEqual(sampled)
  for (const generated of sampled) expect(parseWsCase(JSON.stringify(generated))).toEqual(generated)
  expect(() => parseWsCase('{"kind":"ws","route":"nowhere"}')).toThrow()
})
