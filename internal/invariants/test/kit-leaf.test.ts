import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { NODE_BRIDGE_MARKER_KEYS as original } from "../../../packages/core/src/server/bridge-markers.ts"
import {
  IDENTITY_SENSITIVE_PACKAGES,
  matchesSingleCopyDeclaration,
} from "../../../packages/core/src/single-copy.ts"
import { NODE_BRIDGE_MARKER_KEYS as candidate } from "../../../packages/kit/src/server/runtime-core.ts"
import { isIdentitySensitivePackage } from "../../../packages/web/src/internal/identity-policy.ts"
import { checkKitLeaf } from "../../../scripts/check-kit-leaf.ts"
import { kitClosure, kitSymbols } from "../../../scripts/kit-closure.ts"

const root = resolve(import.meta.dir, "../../..")
test("kit is covered by the existing CLI single-copy policy and build deduplication", () => {
  expect(matchesSingleCopyDeclaration(IDENTITY_SENSITIVE_PACKAGES, "@nifrajs/kit")).toBe(true)
  expect(isIdentitySensitivePackage("@nifrajs/kit")).toBe(true)
})
test("the shared symbols retain every original binding and wire spelling", () => {
  const kit = join(root, "packages/kit/src")
  const core = join(root, "packages/core/src")
  const symbols = kitSymbols(core, kitClosure(root))
  const hooks = kitSymbols(core, [
    "server/auth.ts",
    "server/install.ts",
    "server/server.ts",
  ]).filter((entry) =>
    /^(AUTHENTICATED|BUN_NATIVE_REQUEST_SAFE|INSTALL_RESPONSE_OBSERVER|TRUSTED_ORIGINS)=/.test(
      entry,
    ),
  )
  expect(hooks).toHaveLength(4)
  expect(symbols.length).toBeGreaterThan(10)
  expect(kitSymbols(kit, [...new Bun.Glob("**/*.ts").scanSync({ cwd: kit })])).toEqual(
    [...symbols, ...hooks, 'COPIES="nifra.kit.copies"'].sort(),
  )
  expect(candidate).toEqual(original)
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
    for (const source of ["@nifrajs/core", "@nifrajs/core2/server", "@nifrajs/kit/../core"]) {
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
