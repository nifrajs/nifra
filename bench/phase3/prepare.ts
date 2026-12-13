import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import ts from "typescript"
import { kitClosure } from "../../scripts/kit-closure.ts"
import { splitServer } from "./split.ts"

/** Materialize the private benchmark package only in a fresh checkout. */
export function prepare(root: string, layout: "A" | "B") {
  if (realpathSync(root) === realpathSync(resolve(import.meta.dir, "../..")))
    throw Error("Use a disposable checkout")
  const core = join(root, "packages/core")
  const next = join(root, "packages/core2")
  const kit = join(root, "packages/kit")
  const partial = existsSync(join(next, "PORTING.md"))
  if (existsSync(next) && (!partial || existsSync(join(next, "package.json"))))
    throw Error("Candidate already exists")
  const files = kitClosure(root)
  const manifest = JSON.parse(readFileSync(join(core, "package.json"), "utf8"))
  manifest.name = "@nifrajs/core2"
  manifest.private = true
  manifest.repository.directory = "packages/core2"
  manifest.dependencies = { ...manifest.dependencies, "@nifrajs/kit": "workspace:*" }
  mkdirSync(next, { recursive: true })
  writeFileSync(join(next, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  // Only unported files come from the oracle. Both layouts exercise the same independent modules.
  cpSync(join(core, "src"), join(next, "src"), { recursive: true, force: false })
  const config = JSON.parse(readFileSync(join(core, "tsconfig.build.json"), "utf8"))
  config.compilerOptions.incremental = false
  if (layout === "A") config.compilerOptions.stripInternal = true
  writeFileSync(join(next, "tsconfig.build.json"), `${JSON.stringify(config, null, 2)}\n`)
  // Private to the race checkout. Core still needs internal kit leaves during the spike.
  const kitManifest = join(kit, "package.json")
  const pkg = JSON.parse(readFileSync(kitManifest, "utf8"))
  pkg.exports["./*"] = { bun: "./src/*.ts", types: "./dist/*.d.ts", default: "./dist/*.js" }
  writeFileSync(kitManifest, `${JSON.stringify(pkg, null, 2)}\n`)
  for (const file of files) {
    const path = join(next, "src", file)
    const spec = `@nifrajs/kit/${file.slice(0, -3)}`
    // The Deno probe must run on each query-based reload of this dispatcher.
    const source =
      file === "server/body-lane.ts"
        ? readFileSync(join(kit, "src", file), "utf8")
            .replaceAll('from "./', 'from "@nifrajs/kit/server/')
            .replaceAll('from "../types.ts"', 'from "@nifrajs/kit/types"')
            .replaceAll('.ts"', '"')
        : `export * from "${spec}"\n`
    if (file === "mount.ts") {
      const original = ts.createSourceFile(
        path,
        readFileSync(path, "utf8"),
        ts.ScriptTarget.Latest,
        true,
      )
      const types = original.statements
        .filter(
          (s) =>
            ts.isTypeAliasDeclaration(s) ||
            ts.isInterfaceDeclaration(s) ||
            ts.isImportDeclaration(s),
        )
        .map((s) => s.getText())
      const keys = original.statements
        .filter(ts.isVariableStatement)
        .flatMap((s) => s.declarationList.declarations.map((d) => d.name.getText()))
        .filter((name) => name.startsWith("NIFRA_BACKEND_"))
      writeFileSync(
        path,
        [source, `import type {${keys.join(",")}} from "@nifrajs/kit/mount"`, ...types].join("\n"),
      )
    } else writeFileSync(path, source)
  }
  const server = join(next, "src/server/server.ts")
  const code = readFileSync(server, "utf8").replace(
    /export type CtxSet = ResponseControls & \{[\s\S]*?\n\}/,
    'export type CtxSet = import("@nifrajs/kit/types").CtxSet',
  )
  writeFileSync(server, code)
  const ctx = join(next, "src/server/request-context.ts")
  writeFileSync(
    ctx,
    readFileSync(ctx, "utf8")
      .replace("setValue: CtxSet", "setValue: LazyResponseControls")
      .replace("get set(): CtxSet", "get set(): LazyResponseControls"),
  )
  if (layout === "A") splitServer(server)
  if (partial)
    execFileSync("git", ["diff", "--exit-code", "HEAD", "--", "packages/core2/src"], {
      cwd: root,
      stdio: "inherit",
    })
}
