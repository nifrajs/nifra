import { expect, expectTypeOf, test } from "bun:test"
import { realpathSync } from "node:fs"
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

test("the root and types subpath accept exactly a value or its promise", () => {
  expectTypeOf<kit.MaybePromise<string>>().toEqualTypeOf<string | Promise<string>>()
  expectTypeOf<MaybePromise<string>>().toEqualTypeOf<kit.MaybePromise<string>>()
})
