import { describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findCommandSpec } from "../src/command-catalog.ts"
import { type BrowserEngineLoader, browseApp, loadProjectEngine } from "../src/mcp-browse.ts"
import { createFixtureRoot } from "./fixture-root.ts"

const APP = join(import.meta.dir, "../../../examples/cli-react")

/** Stands in for the browser: reads pages over HTTP from the app `browseApp` serves. */
const httpEngine = (seen: { page?: string; script?: number; closed?: boolean }) => {
  const loader: BrowserEngineLoader = async (_cwd, onProblem) => async () => {
    let at = ""
    return {
      goto: async (url) => {
        at = url
        seen.page = await (await fetch(url)).text()
        const script = /<script type="module" src="([^"]+)"/.exec(seen.page)?.[1]
        if (script !== undefined) seen.script = (await fetch(new URL(script, url))).status
        for (let i = 0; i < 60; i++) onProblem({ kind: "console", message: "x".repeat(2_000) })
      },
      url: async () => at,
      resolve: async () => [],
      snapshot: async () => "- main",
      act: async () => {},
      close: async () => {
        seen.closed = true
      },
    }
  }
  return loader
}

describe("browseApp", () => {
  test("builds the app, serves its client assets and closes the browser", async () => {
    const seen: { page?: string; script?: number; closed?: boolean } = {}
    const report = await browseApp(APP, { path: "/" }, httpEngine(seen))
    if ("error" in report) throw new Error(report.error)
    expect(report.ok).toBe(true)
    expect(report.outline).toBe("- main")
    expect(seen.page).toContain("rendered on the server")
    expect(seen.script).toBe(200)
    expect(seen.closed).toBe(true)
    expect(report.problems).toHaveLength(50)
    expect(report.problems[0]?.message).toHaveLength(1_000)
    expect(report.droppedProblems).toBe(10)
    expect(report.serverErrors).toEqual([])
  }, 60_000)

  test("returns bad input and a failed browser as errors", async () => {
    expect(await browseApp(APP, { path: "https://example.com" })).toEqual({
      error: 'path must be a path on the app, such as "/login"',
    })
    const report = await browseApp(APP, {}, async () => {
      throw new Error("no browser")
    })
    expect(report).toEqual({ error: "Error: no browser" })
  })

  test("names the packages a project lacks, and loads the engine where they are", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-browse-test-"))
    try {
      await expect(loadProjectEngine(dir, () => {})).rejects.toThrow("bun add -d @nifrajs/e2e")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    expect(typeof (await loadProjectEngine(APP, () => {}))).toBe("function")
  })

  test("renders the stylesheet loading mode the app asks for", async () => {
    const dir = createFixtureRoot("tmp-browse-css-")
    try {
      for (const name of ["routes", "backend", "frontend"]) {
        await cp(join(APP, name), join(dir, name), { recursive: true })
      }
      const config = await Bun.file(join(APP, "nifra.config.ts")).text()
      await writeFile(
        join(dir, "nifra.config.ts"),
        `${config}\nexport const cssLoading = "deferred"\n`,
      )
      const seen: { page?: string } = {}
      const report = await browseApp(dir, {}, httpEngine(seen))
      if ("error" in report) throw new Error(report.error)
      expect(seen.page).toMatch(/<link[^>]*rel="stylesheet"[^>]*media="print"/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  test("refuses an app that asks for one stylesheet, which only Vite writes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-browse-split-"))
    try {
      await mkdir(join(dir, "routes"))
      await writeFile(
        join(dir, "nifra.config.ts"),
        'export const adapter = {}\nexport const clientModule = "@x/client"\nexport const cssCodeSplit = false\n',
      )
      const report = await browseApp(dir, {})
      expect("error" in report ? report.error : "").toContain("this app builds with Vite")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("refuses an app that builds with Vite", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-browse-vite-"))
    try {
      await mkdir(join(dir, "routes"))
      await writeFile(
        join(dir, "nifra.config.ts"),
        'export const adapter = {}\nexport const clientModule = "@x/client"\nexport const vitePlugins = [{ name: "x" }]\n',
      )
      const report = await browseApp(dir, {})
      expect("error" in report ? report.error : "").toContain("this app builds with Vite")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("nifra browse command", () => {
  const spec = findCommandSpec("browse")

  test("takes steps as JSON text from argv and refuses anything else", () => {
    expect(spec?.input.parse({ path: "/a", steps: '[{"goto":"/b"}]' })).toMatchObject({
      path: "/a",
      steps: [{ goto: "/b" }],
    })
    expect(() => spec?.input.parse({ steps: "{" })).toThrow("steps must be a JSON array")
    expect(() => spec?.input.parse({ steps: "{}" })).toThrow("steps must be a JSON array")
  })

  test("renders each step, the page and what went wrong", () => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: render reads only the fields given here.
    const lines = spec?.render({
      ok: false,
      url: "/a",
      steps: [
        { step: "goto /a", ok: true },
        { step: "tap x", ok: false, error: "gone" },
      ],
      outline: "- main",
      problems: [{ kind: "console", message: "bad" }],
      droppedProblems: 3,
      serverErrors: [{ message: "Error: boom" }],
      buildMs: 1,
    } as never)
    expect(lines).toEqual([
      "✓ goto /a",
      "✖ tap x - gone",
      "",
      "at /a",
      "- main",
      "console: bad",
      "3 more browser problems were not kept",
      "server: Error: boom",
    ])
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: render reads only error.
    expect(spec?.render({ ok: false, error: "nope" } as never)).toEqual(["[nifra] nope"])
  })

  test("a cancelled call does not start the browser", async () => {
    const controller = new AbortController()
    controller.abort()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: run reads only cwd and signal.
    const out = await spec?.run({ path: "/" }, { cwd: APP, signal: controller.signal } as never)
    expect(out).toEqual({ ok: false, error: "browse cancelled before it started." })
  })

  test("a cancelled run leaves no build directory behind", async () => {
    const parents = () =>
      readdirSync(tmpdir()).filter((name) => name.startsWith("nifra-browse-run-"))
    const before = new Set(parents())
    const fresh = () => parents().filter((name) => !before.has(name))
    const controller = new AbortController()
    let seen = 0
    // Cancel as soon as the parent has made the directory the child builds into.
    const watcher = setInterval(() => {
      if (fresh().length > 0) {
        seen += 1
        controller.abort()
      }
    }, 2)
    try {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: run reads only cwd and signal.
      await spec?.run({ path: "/" }, { cwd: APP, signal: controller.signal } as never)
    } finally {
      clearInterval(watcher)
    }
    expect(seen).toBeGreaterThan(0)
    expect(fresh()).toEqual([])
  }, 60_000)

  test("runs in a child process and reports its refusal", async () => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: run reads only cwd.
    const out = await spec?.run({ path: "https://example.com" }, { cwd: APP } as never)
    expect(out).toEqual({ ok: false, error: 'path must be a path on the app, such as "/login"' })
  }, 60_000)
})
