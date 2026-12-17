import { expect, expectTypeOf, test } from "bun:test"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as kit from "@nifrajs/kit"
import type { MaybePromise } from "@nifrajs/kit/types"
import * as source from "../src/index.ts"

test("the public Bun entry resolves to a single copy of the kit source", () => {
  const entry = fileURLToPath(import.meta.resolve("@nifrajs/kit"))
  expect(realpathSync(entry)).toBe(
    realpathSync(fileURLToPath(new URL("../src/index.ts", import.meta.url))),
  )
  expect(kit).toBe(source)
})

test("every Bun export condition names a source file inside the package", () => {
  const root = fileURLToPath(new URL("..", import.meta.url))
  const manifest: { exports: Record<string, { bun?: string } | string> } = JSON.parse(
    readFileSync(`${root}package.json`, "utf8"),
  )
  expect(manifest.exports["."]).toMatchObject({ bun: "./src/index.ts" })
  for (const [name, spec] of Object.entries(manifest.exports)) {
    if (typeof spec === "string" || spec.bun === undefined || name.includes("*")) continue
    expect(existsSync(`${root}${spec.bun.slice(2)}`)).toBe(true)
  }
})

test("the root and types subpath accept exactly a value or its promise", () => {
  expectTypeOf<kit.MaybePromise<string>>().toEqualTypeOf<string | Promise<string>>()
  expectTypeOf<MaybePromise<string>>().toEqualTypeOf<kit.MaybePromise<string>>()
})
