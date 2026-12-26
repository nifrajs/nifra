import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

async function runGate(index?: string) {
  const root = await mkdtemp(join(tmpdir(), "doc-samples-"))
  try {
    if (index !== undefined) {
      const docs = join(root, "site/routes/docs")
      await mkdir(docs, { recursive: true })
      await writeFile(join(docs, "index.tsx"), index)
    }
    const gate = join(import.meta.dir, "check-doc-samples.ts")
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { main } from ${JSON.stringify(gate)}; main(${JSON.stringify(root)})`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    )
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
    return { code, stderr }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test("a docs tree with no checkable sample fails the gate instead of passing it", async () => {
  const result = await runGate()
  expect(result.code).toBe(1)
  expect(result.stderr).toContain("nothing was checked")
})

const standalone = 'const OTHER = `import { server } from "@nifrajs/core/server"`'

test("a renamed project block cannot fall back to standalone checking", async () => {
  const result = await runGate(standalone)
  expect(result.code).toBe(1)
  expect(result.stderr).toContain("index.tsx > HELLO: missing or skipped")
})

test("the gate reports missing exports, relative modules and loader routes by block", async () => {
  const result = await runGate(`${standalone}
    const HELLO = \`import { server } from "@nifrajs/core/server"
export const backend = server().get("/users", () => [])\`
    const CLIENT = \`import type { Missing } from "./backend/app"
import type { Other } from "./missing"\`
    const LOADER = \`import type { Route } from "./+types/index"
export function loader({ api }: Route.LoaderArgs) { return api.typo.get() }\`
    const PAGE = \`export default function Page() { return null }\`
  `)
  expect(result.code).toBe(1)
  expect(result.stderr).toMatch(/index\.tsx > CLIENT:1 TS\d+ .*Missing/)
  expect(result.stderr).toContain("index.tsx > CLIENT:2 TS2307")
  expect(result.stderr).toMatch(/index\.tsx > LOADER:2 TS\d+ .*typo/)
}, 30_000)

test("a type-correct tutorial returning the wrong value fails at runtime", async () => {
  const index = await readFile(join(import.meta.dir, "../site/routes/docs/index.tsx"), "utf8")
  const result = await runGate(`${standalone}\n${index.replace("id: c.params.id", 'id: "wrong"')}`)
  expect(result.code).toBe(1)
  expect(result.stderr).toContain("index.tsx: runtime check failed")
  expect(result.stderr).toContain("wrong")
}, 30_000)
