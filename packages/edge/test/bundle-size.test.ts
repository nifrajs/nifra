import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

/**
 * The whole point of `@nifrajs/edge` is a small self-contained bundle. This guards it: bundle the
 * entry with core's lane inlined (an edge worker ships one file), minified, and assert the gzipped
 * size stays under a ceiling. A regression - e.g. accidentally reaching into a heavy corner of
 * `@nifrajs/core` - trips this before it ships.
 *
 * Measured at authoring: ~7.5 KB gz (raw ~22 KB); ~9.4 KB once the lane refused cross-site form
 * bodies; 9,607 B once header reads on Deno skipped building the whole header list (+158 B); 9,766 B
 * with Bun's prototype-guard cursor stack, which ships here unused (+86 B); 9,882 B once a client's
 * body that fails while it is read answers 400 instead of 500 (+120 B); 9,983 B (from 9,885) once a
 * `bigint` in a JSON answer is written as its decimal string, as on core; 10,028 B (from 9,983)
 * once a route that sets a header, cookie or status with no response hook skips the resident-body
 * record; 10,414 B (from 10,028) once a plain `Date` in a JSON answer is written ahead of the
 * serializer, as on core (V8's serializer also slows at a `Date`: Deno -22% instructions on 50 Date
 * rows); 10,566 B (from 10,489) once that writer copies only what the engine tags a plain object,
 * and lists; 10,111 B (from 10,580) once the Date writer is gone and a `Date` is left to the serializer,
 * which writes it as `toJSON` does; 10,085 B (from 10,060 B in the same run) with Deno's framed JSON
 * text path, which the runtime guard leaves unused on edge; 10,178 B (from 10,106) once an unsafe route
 * with no body schema refuses a cross-site form post, 10,196 B with core's refusal of a post that has no
 * content type; 10,243 B (from 10,196) once that refusal also tells a browser-managed `Authorization`
 * scheme from a script-set one; 10,321 B with the router's dynamic-match admission window, which
 * caches interleaved hot dynamic paths (10 -> 33 M finds/s on eight alternating paths); 10,442 B (from 10,321) with
 * the synchronous JSON body lane that lets a native engine answer a POST without a promise, unused
 * on edge; 10,499 B once form writes also honor Fetch Metadata when Origin is absent; 10,761 B with
 * static lookup by comparison on the router, which avoids hashing each request's path. The ceiling
 * includes a small margin for the measured bundle.
 */
const CEILING_GZIP_BYTES = 10_790

test(`self-contained bundle stays under ${CEILING_GZIP_BYTES} B gzipped`, async () => {
  const built = await Bun.build({
    entrypoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    minify: true,
    target: "browser",
  })
  expect(built.success).toBe(true)

  let raw = 0
  const chunks: Uint8Array[] = []
  for (const output of built.outputs) {
    const bytes = new Uint8Array(await output.arrayBuffer())
    raw += bytes.byteLength
    chunks.push(bytes)
  }
  const merged = new Uint8Array(raw)
  let at = 0
  for (const c of chunks) {
    merged.set(c, at)
    at += c.byteLength
  }
  const gz = Bun.gzipSync(merged, { level: 9 }).byteLength

  // Surfaced on failure so the ratchet says by how much and against what.
  expect({ gz, ceiling: CEILING_GZIP_BYTES, raw }).toMatchObject({
    gz: expect.any(Number),
  })
  expect(gz).toBeLessThanOrEqual(CEILING_GZIP_BYTES)
})
