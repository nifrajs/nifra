import { describe, expect, test } from "bun:test"
import { type FakeEngineOptions, fakeEngine } from "../../e2e/src/fake.ts"
import { type BrowseInput, parseBrowseInput, runBrowse } from "../src/browse.ts"

const BASE = "http://127.0.0.1:4000"

const pages: FakeEngineOptions["pages"] = {
  "/login": [
    { role: "textbox", label: "Email", name: "Email" },
    { role: "button", name: "Sign in", text: "Sign in" },
    { role: "link", name: "Docs", text: "Docs" },
    { role: "status", text: "Ready", testId: "state", hidden: true },
  ],
  "/dashboard": [{ role: "heading", name: "Welcome", text: "Welcome Ada" }],
}

const parsed = (value: unknown): BrowseInput => {
  const result = parseBrowseInput(value)
  if ("error" in result) throw new Error(result.error)
  return result.input
}

const run = async (value: unknown, onAct?: FakeEngineOptions["onAct"]) => {
  // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: the option is optional and may not be set to undefined.
  const { factory, log } = fakeEngine({ pages, ...(onAct === undefined ? {} : { onAct }) })
  const engine = await factory({ baseUrl: BASE, cookies: [], hydration: "auto" })
  let time = 0
  const result = await runBrowse(engine, BASE, parsed(value), {
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
  })
  return { result, log }
}

describe("runBrowse", () => {
  test("runs a flow and reports the final page", async () => {
    const { result, log } = await run(
      {
        path: "/login",
        steps: [
          { fill: { label: "Email" }, value: "ada@example.test" },
          { tap: { role: "button", name: "Sign in" } },
          { expectUrl: "/dashboard" },
          { expect: { role: "heading" }, contains: "Ada" },
        ],
      },
      (node) => (node.name === "Sign in" ? "/dashboard" : undefined),
    )
    expect(result.ok).toBe(true)
    expect(result.url).toBe("/dashboard")
    expect(result.outline).toContain("Welcome Ada")
    expect(log.map((entry) => entry.kind)).toEqual(["goto", "fill", "tap", "goto"])
  })

  test("a typed value is not repeated in the report", async () => {
    const { result } = await run({
      path: "/login",
      steps: [{ fill: { label: "Email" }, value: "hunter2-secret" }],
    })
    expect(JSON.stringify(result.steps)).not.toContain("hunter2-secret")
  })

  test("stops at the first failing step and still returns the page", async () => {
    const { result, log } = await run({
      path: "/login",
      steps: [{ expect: { text: "Nope" } }, { tap: { role: "button" } }],
    })
    expect(result.ok).toBe(false)
    expect(result.steps).toHaveLength(2)
    expect(result.steps[1]).toEqual({
      step: 'expect text="Nope"',
      ok: false,
      error: "no visible element matched",
    })
    expect(result.outline).toContain("Sign in")
    expect(log.map((entry) => entry.kind)).toEqual(["goto"])
  })

  test("expect hidden passes for a hidden element and fails for a shown one", async () => {
    const hidden = await run({
      path: "/login",
      steps: [{ expect: { testId: "state" }, hidden: true }],
    })
    expect(hidden.result.ok).toBe(true)
    const shown = await run({
      path: "/login",
      steps: [{ expect: { role: "button" }, hidden: true }],
    })
    expect(shown.result.steps[1]?.error).toBe("it is still visible")
  })

  test("a fill that never takes does not repeat the value from the call log", async () => {
    const result = await runBrowse(
      {
        goto: async () => {},
        url: async () => `${BASE}/login`,
        resolve: async () => [],
        snapshot: async () => "- textbox",
        act: async () => {
          throw new Error(
            'Timeout 5000ms exceeded.\nCall log:\n  - fill("hun\\"ter2-secret")\n  - element is not editable',
          )
        },
        close: async () => {},
      },
      BASE,
      parsed({
        path: "/login",
        steps: [{ fill: { label: "Email" }, value: 'hun"ter2-secret' }],
      }),
    )
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain("ter2-secret")
    expect(result.steps[1]?.error).toContain('fill("[typed value]")')
    expect(result.steps[1]?.error).toContain("element is not editable")
  })

  test("a typed value is not repeated in the page outline", async () => {
    const result = await runBrowse(
      {
        goto: async () => {},
        url: async () => `${BASE}/login`,
        resolve: async () => [],
        snapshot: async () =>
          [
            '- textbox "Password": hunter2-secret',
            '- \'textbox "Note: x"\': "a: b, \\"quoted\\""',
            "- textbox \"Other\": 'it''s: ok'",
            '- textbox "Pin":',
            "  - /placeholder: PIN",
            "  - text: ab",
            "- paragraph: ab",
            "- paragraph: you typed hunter2-secret",
            '- textbox "Prefilled": ada',
          ].join("\n"),
        act: async () => {},
        close: async () => {},
      },
      BASE,
      parsed({
        path: "/login",
        steps: [
          { fill: { label: "Password" }, value: "hunter2-secret" },
          { fill: { label: "Note" }, value: 'a: b, "quoted"' },
          { fill: { label: "Other" }, value: "it's: ok" },
          { fill: { label: "Pin" }, value: "ab" },
        ],
      }),
    )
    expect(result.outline.split("\n")).toEqual([
      '- textbox "Password": [typed value]',
      "- 'textbox \"Note: x\"': [typed value]",
      '- textbox "Other": [typed value]',
      '- textbox "Pin":',
      "  - /placeholder: PIN",
      "  - text: [typed value]",
      "- paragraph: ab",
      "- paragraph: you typed [typed value]",
      '- textbox "Prefilled": ada',
    ])
  })

  test("an expectation stops when the page leaves the app between two polls", async () => {
    let at = `${BASE}/login`
    const result = await runBrowse(
      {
        goto: async () => {},
        url: async () => at,
        resolve: async () => (at === `${BASE}/login` ? [] : [{ visible: true, text: "Welcome" }]),
        snapshot: async () => "",
        act: async () => {},
        close: async () => {},
      },
      BASE,
      parsed({ path: "/login", steps: [{ expect: { text: "Welcome" } }] }),
      {
        sleep: async () => {
          at = "https://elsewhere.example/page"
        },
      },
    )
    expect(result.ok).toBe(false)
    expect(result.steps[1]?.error).toBe("the page left the app for https://elsewhere.example")
  })

  test("a goto after the page left the app fails instead of running", async () => {
    let at = `${BASE}/login`
    const went: string[] = []
    const result = await runBrowse(
      {
        goto: async (url) => {
          went.push(url)
        },
        url: async () => at,
        resolve: async () => [],
        snapshot: async () => "",
        act: async () => {
          at = "https://elsewhere.example/page"
        },
        close: async () => {},
      },
      BASE,
      parsed({ path: "/login", steps: [{ tap: { text: "Docs" } }, { goto: "/dashboard" }] }),
    )
    expect(result.ok).toBe(false)
    expect(result.steps[2]?.error).toBe("the page left the app for https://elsewhere.example")
    expect(went).toEqual([`${BASE}/login`])
  })

  test("a navigation off the app stops the run and reads nothing there", async () => {
    let at = `${BASE}/login`
    let snapshots = 0
    const result = await runBrowse(
      {
        goto: async () => {},
        url: async () => at,
        resolve: async () => [],
        snapshot: async () => {
          snapshots += 1
          return "external"
        },
        act: async () => {
          at = "https://elsewhere.example/page"
        },
        close: async () => {},
      },
      BASE,
      parsed({
        path: "/login",
        steps: [{ tap: { text: "Docs" } }, { fill: { label: "Email" }, value: "x" }],
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.steps[2]?.error).toBe("the page left the app for https://elsewhere.example")
    expect(result.url).toBe("https://elsewhere.example")
    expect(result.outline).toBe("")
    expect(snapshots).toBe(0)
  })

  test("an outline with no line break is cut at the limit", async () => {
    const result = await runBrowse(
      {
        goto: async () => {},
        url: async () => `${BASE}/`,
        resolve: async () => [],
        snapshot: async () => `- text: ${"x".repeat(20_000)}`,
        act: async () => {},
        close: async () => {},
      },
      BASE,
      parsed({}),
    )
    expect(result.outline.length).toBeLessThan(12_100)
    expect(result.outline.endsWith("\n[outline truncated]")).toBe(true)
  })

  test("a long outline is cut at a line", async () => {
    const result = await runBrowse(
      {
        goto: async () => {},
        url: async () => `${BASE}/`,
        resolve: async () => [],
        snapshot: async () => "- text: row\n".repeat(5_000),
        act: async () => {},
        close: async () => {},
      },
      BASE,
      parsed({}),
    )
    expect(result.outline.length).toBeLessThan(12_100)
    expect(result.outline.endsWith("- text: row\n[outline truncated]")).toBe(true)
  })
})

describe("parseBrowseInput", () => {
  test("defaults to the root path with no steps", () => {
    expect(parsed({})).toEqual({ path: "/", steps: [] })
  })

  test("builds a selector with exact and nth", () => {
    expect(
      parsed({ steps: [{ press: { text: "Row", exact: true, nth: 1 }, key: "Enter" }] }).steps[0],
    ).toEqual({
      kind: "act",
      selector: [
        { kind: "text", text: "Row", exact: true },
        { kind: "nth", index: 1 },
      ],
      action: { kind: "press", key: "Enter" },
    })
  })

  test.each([
    [null, "input must be an object"],
    [{ url: "/" }, 'input has an unknown key "url"'],
    [{ path: "https://example.com" }, "path must be a path on the app"],
    [{ path: "//example.com" }, "path must be a path on the app"],
    [{ steps: [{ goto: "https://example.com" }] }, "steps[0].goto must be a path on the app"],
    [{ steps: "tap" }, "steps must be an array"],
    [{ steps: Array.from({ length: 51 }, () => ({ goto: "/" })) }, "at most 50"],
    [{ steps: [{}] }, "needs exactly one of goto"],
    [{ steps: [{ goto: "/", tap: { text: "a" } }] }, "needs exactly one of goto"],
    [{ steps: [{ tap: { text: "a" }, value: "b" }] }, 'unknown key "value"'],
    [{ steps: [{ tap: {} }] }, "needs exactly one of role"],
    [{ steps: [{ tap: { role: "button", label: "a" } }] }, "needs exactly one of role"],
    [{ steps: [{ tap: { text: "a", name: "b" } }] }, "name only applies to role"],
    [{ steps: [{ tap: { text: "a", nth: -1 } }] }, "nth must be a whole number"],
    [{ steps: [{ tap: { text: "a", exact: "yes" } }] }, "exact must be true or false"],
    [{ steps: [{ fill: { label: "a" } }] }, "value must be a string"],
    [{ steps: [{ press: { label: "a" } }] }, "key must be a string"],
    [{ steps: [{ expect: { text: "a" }, hidden: true, contains: "b" }] }, "cannot combine"],
  ])("refuses %j", (value, reason) => {
    const result = parseBrowseInput(value)
    expect("error" in result ? result.error : "accepted").toContain(reason)
  })
})
