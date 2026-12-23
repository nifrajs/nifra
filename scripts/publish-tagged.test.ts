import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { type NpmRunner, publishTagged } from "./publish-tagged.ts"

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

function recorder(published: string, publishExit = 0) {
  const calls: string[] = []
  const npm: NpmRunner = async (args, cwd) => {
    calls.push(`${basename(cwd)}: ${args.join(" ")}`)
    return args[0] === "view"
      ? { exitCode: 0, stdout: published }
      : { exitCode: publishExit, stdout: "" }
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
  ])
})

test("skips a version npm holds, and reports a refused publish", async () => {
  const root = workspace({ new: tagged })
  const held = recorder("2.0.0\n")
  expect(await publishTagged(root, held.npm, () => {})).toEqual([])
  expect(held.calls).toHaveLength(1)
  expect(await publishTagged(root, recorder("", 1).npm, () => {})).toEqual(["@x/new@2.0.0"])
})

test("tagged packages publish before changesets puts everything on latest", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  const chain: string = scripts["changeset:publish"]
  expect(chain).toContain("publish-tagged.ts && changeset publish")
  const web = new URL("../packages/web-blood/package.json", import.meta.url)
  expect(JSON.parse(readFileSync(web, "utf8")).publishConfig.tag).toBe("experimental")
})
