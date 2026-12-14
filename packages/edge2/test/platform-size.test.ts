import { expect, test } from "bun:test"
import { resolve } from "node:path"

test("the self-contained edge server with platform support fits the original ceiling", async () => {
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../src/index.ts")],
    target: "browser",
    minify: true,
  })
  expect(bundle.outputs).toHaveLength(1)
  const bytes = new Uint8Array(await bundle.outputs[0]!.arrayBuffer())
  expect(Bun.gzipSync(bytes, { level: 9 }).byteLength).toBeLessThanOrEqual(10530)
})
