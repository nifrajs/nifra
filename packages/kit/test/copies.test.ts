import { expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { version } from "../package.json"

test("the detector reports both physical copies once and ignores hot reloads", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kit-copies-"))
  try {
    for (const copy of ["left", "right"])
      cpSync(join(import.meta.dir, "../src"), join(cwd, copy), { recursive: true })
    for (const mode of ["development", "production"]) {
      const result = Bun.spawnSync(
        [
          process.execPath,
          "-e",
          `
 await import("./left/index.ts")
 await import("./left/index.ts?hot")
 await import("./right/edge-kit.ts")
 await import("./right/mount.ts")
 console.log(globalThis[Symbol.for("nifra.kit.copies")]?.length ?? 0)
 `,
        ],
        { cwd, env: { ...process.env, NODE_ENV: mode } },
      )
      const message = result.stderr.toString()
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString().trim()).toBe(mode === "production" ? "0" : "2")
      if (mode === "production") expect(message).toBe("")
      else {
        expect(message.match(/is loaded/g)).toHaveLength(1)
        expect(message).toContain(version)
        expect(message).toContain("left/")
        expect(message).toContain("right/")
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

import { spyOn } from "bun:test"
import { recordKitCopy } from "../src/copies.ts"

test("duplicate diagnostics identify both versions and remain idempotent", () => {
  const key = Symbol.for("nifra.kit.copies")
  const previous = Reflect.get(globalThis, key)
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  try {
    Reflect.set(globalThis, key, ["file:///other/copies.ts (1.0.0)"])
    recordKitCopy()
    recordKitCopy()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain("1.0.0")
  } finally {
    warn.mockRestore()
    Reflect.set(globalThis, key, previous)
  }
})

test("production browser routing drops the installation registry and environment checks", async () => {
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, "../src/router/router.ts")],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  })
  expect(bundle.success).toBe(true)
  expect(bundle.outputs).toHaveLength(1)
  const code = await bundle.outputs[0]?.text()
  expect(code).toBeDefined()
  expect(code).not.toContain("nifra.kit.copies")
  expect(code).not.toContain('"Deno"')
})

test("copies.ts avoids import.meta syntax and handles missing stack frames", async () => {
  const source = await Bun.file(join(import.meta.dir, "../src/copies.ts")).text()
  expect(source).not.toContain("import.meta")
  // Classic-script parse check: `new Function` rejects `import.meta` at parse time.
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, "../src/copies.ts")],
    target: "browser",
    format: "iife",
  })
  expect(bundle.success).toBe(true)
  const code = await bundle.outputs[0]?.text()
  expect(code).toBeDefined()
  expect(() => new Function(code!)).not.toThrow()
})
