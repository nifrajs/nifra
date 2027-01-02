import { afterEach, expect, test } from "bun:test"
import { appendFile, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FileSessionStore } from "../src/sessions.ts"

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function tornLog() {
  const root = await mkdtemp(join(tmpdir(), "nifra-session-"))
  roots.push(root)
  await new FileSessionStore({ root }).append("s", "a.first")
  const [file] = await readdir(root)
  if (file === undefined) throw new Error("no session file")
  return { root, file: join(root, file) }
}

const listed = async (store: FileSessionStore, limit?: number) =>
  (await store.read("s", limit)).map((entry) => `${entry.seq}:${entry.type}`)

test("an append after a write cut short is still read back", async () => {
  const { root, file } = await tornLog()
  await appendFile(file, '{"version":1,"sessionId":"s","seq":1,"at":1,"ty')
  const store = new FileSessionStore({ root })
  expect((await store.append("s", "b.second")).seq).toBe(1)
  await store.append("s", "c.third")
  expect(await listed(store)).toEqual(["0:a.first", "1:b.second", "2:c.third"])
})

test("a long last entry does not restart the sequence", async () => {
  const { root } = await tornLog()
  // Several strings, since the store cuts each at 16k: one line longer than a tail read.
  const parts = Array.from({ length: 8 }, () => "x ".repeat(8_000))
  await new FileSessionStore({ root }).append("s", "b.long", { parts })
  const store = new FileSessionStore({ root })
  expect(await listed(store, 1)).toEqual(["1:b.long"])
  expect((await store.append("s", "c.third")).seq).toBe(2)
})
