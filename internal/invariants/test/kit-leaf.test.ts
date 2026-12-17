import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  IDENTITY_SENSITIVE_PACKAGES,
  matchesSingleCopyDeclaration,
} from "../../../packages/core/src/single-copy.ts"
import { isIdentitySensitivePackage } from "../../../packages/web/src/internal/identity-policy.ts"
import { checkKitLeaf } from "../../../scripts/check-kit-leaf.ts"

test("kit is covered by the existing CLI single-copy policy and build deduplication", () => {
  expect(matchesSingleCopyDeclaration(IDENTITY_SENSITIVE_PACKAGES, "@nifrajs/kit")).toBe(true)
  expect(isIdentitySensitivePackage("@nifrajs/kit")).toBe(true)
})
test("leaf check rejects runtime, type-only, computed and cyclic dependencies", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-leaf-"))
  try {
    writeFileSync(join(dir, "a.ts"), 'export type {A} from "./b.ts"')
    const b = join(dir, "b.ts")
    writeFileSync(b, "export type A = string")
    expect(checkKitLeaf(dir)).toBe(2)
    writeFileSync(b, 'export type { Method } from "@nifrajs/kit/router"')
    expect(checkKitLeaf(dir, true)).toBe(2)
    expect(() => checkKitLeaf(dir)).toThrow("External import")
    for (const source of ["@nifrajs/core", "@nifrajs/core/server", "@nifrajs/kit/../core"]) {
      writeFileSync(b, `import "${source}"`)
      expect(() => checkKitLeaf(dir, true)).toThrow("External import")
    }
    for (const source of [
      'import "@nifrajs/core"',
      'export type { A } from "@nifrajs/web"',
      'type A=import("@nifrajs/edge").A',
      'import("./a.ts")',
      'require("other")',
      "import(name)",
      'import type {A} from "./a.ts"',
    ]) {
      writeFileSync(b, source)
      expect(() => checkKitLeaf(dir)).toThrow()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
