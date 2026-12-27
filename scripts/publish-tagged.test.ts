import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { commandRunner, type NpmRunner, publishTagged } from "./publish-tagged.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(manifests: Record<string, object>): string {
  const root = mkdtempSync(join(tmpdir(), "publish-tagged-"))
  dirs.push(root)
  for (const [name, manifest] of Object.entries(manifests)) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, "package.json"), JSON.stringify(manifest))
  }
  return root
}

/** `lag` is how many `view` calls after a publish still miss the new version. */
function recorder(published: string, publishExit = 0, lag = 0) {
  const calls: string[] = []
  let listed = published
  let unseen: number | undefined
  const npm: NpmRunner = async (args, cwd) => {
    calls.push(`${basename(cwd)}: ${args.join(" ")}`)
    if (args[0] !== "view") {
      if (publishExit === 0) unseen = lag
      return { exitCode: publishExit, stdout: "" }
    }
    if (unseen !== undefined && unseen-- <= 0) listed = "2.0.0"
    return { exitCode: 0, stdout: listed }
  }
  return { calls, npm }
}

const tagged = { name: "@x/new", version: "2.0.0", publishConfig: { tag: "experimental" } }

test("publishes only packages with their own tag, under that tag", async () => {
  const root = workspace({
    new: tagged,
    plain: { name: "@x/plain", version: "2.0.0" },
    latest: { name: "@x/latest", version: "2.0.0", publishConfig: { tag: "latest" } },
  })
  const { calls, npm } = recorder("")
  expect(await publishTagged(root, npm, () => {})).toEqual([])
  expect(calls).toEqual([
    "new: view @x/new@2.0.0 version",
    "new: publish --tag experimental --access public",
    "new: view @x/new@2.0.0 version",
  ])
})

test("skips a version npm holds, and reports a refused publish", async () => {
  const root = workspace({ new: tagged })
  const held = recorder("2.0.0\n")
  expect(await publishTagged(root, held.npm, () => {})).toEqual([])
  expect(held.calls).toHaveLength(1)
  expect(await publishTagged(root, recorder("", 1).npm, () => {})).toEqual(["@x/new@2.0.0"])
})

/** Time moves only when the script sleeps or a test advances it. */
function fakeClock() {
  let time = 0
  const waits: number[] = []
  return {
    waits,
    now: () => time,
    advance: (ms: number) => {
      time += ms
    },
    sleep: async (ms: number) => {
      waits.push(ms)
      time += ms
    },
  }
}

test("waits until npm lists what it published, so changesets does not publish it again", async () => {
  const root = workspace({ new: tagged })
  const { calls, npm } = recorder("", 0, 3)
  const clock = fakeClock()
  expect(await publishTagged(root, npm, () => {}, clock)).toEqual([])
  expect(clock.waits).toHaveLength(3)
  expect(calls.at(-1)).toBe("new: view @x/new@2.0.0 version")
  expect(calls.filter((call) => call.includes("publish"))).toHaveLength(1)
})

test("stops at 15 minutes of elapsed time, however slow each lookup is", async () => {
  const root = workspace({ new: tagged, other: { ...tagged, name: "@x/other" } })
  const clock = fakeClock()
  const limits: number[] = []
  const npm: NpmRunner = async (args, _cwd, timeoutMs) => {
    if (args[0] === "view" && timeoutMs !== undefined) {
      limits.push(timeoutMs - (15 * 60_000 - clock.now()))
      clock.advance(Math.min(timeoutMs, 11_000))
    }
    return { exitCode: args[0] === "view" ? 1 : 0, stdout: "" }
  }
  const failed = await publishTagged(root, npm, () => {}, clock)
  expect(failed.sort()).toEqual(["@x/new@2.0.0", "@x/other@2.0.0"])
  expect(clock.now()).toBe(15 * 60_000)
  // Every lookup was limited to exactly the time left.
  expect(new Set(limits)).toEqual(new Set([0]))
})

test("kills a command that outlives its limit", async () => {
  const run = commandRunner([process.execPath, "-e", "setTimeout(() => {}, 60_000)"])
  expect((await run([], import.meta.dir, 200)).exitCode).not.toBe(0)
})

test("tagged packages publish before changesets puts everything on latest", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  const chain: string = scripts["changeset:publish"]
  expect(chain).toContain("publish-tagged.ts && changeset publish")
  const web = new URL("../packages/web-blood/package.json", import.meta.url)
  expect(JSON.parse(readFileSync(web, "utf8")).publishConfig.tag).toBe("experimental")
})
