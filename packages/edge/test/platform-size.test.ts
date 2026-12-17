import { expect, test } from "bun:test"
import { resolve } from "node:path"

for (const [entry, ceiling] of [
  ["index", 10_530],
  ["full", 17_000],
  ["inputs", 3_600],
] as const) {
  test(`edge ${entry} stays within ${ceiling} bytes gzip`, async () => {
    const bundle = await Bun.build({
      entrypoints: [resolve(import.meta.dir, `../src/${entry}.ts`)],
      target: "browser",
      minify: true,
    })
    expect(bundle.outputs).toHaveLength(1)
    const bytes = new Uint8Array(await bundle.outputs[0]!.arrayBuffer())
    expect(Bun.gzipSync(bytes, { level: 9 }).byteLength).toBeLessThanOrEqual(ceiling)
  })
}
