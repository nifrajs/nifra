import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { Glob } from "bun"
import ts from "typescript"
import { discoverRoutes } from "../packages/web/src/fs.ts"
import { generateServerManifest } from "../packages/web/src/internal/codegen.ts"
import { ROUTE_TYPES_DIR, writeRouteTypes } from "../packages/web/src/route-types.ts"

export interface DocProject {
  readonly page: string
  readonly files: Readonly<Record<string, string>>
}

// Paths belong to the harness. Only the module bodies come from the published examples.
export const projects: readonly DocProject[] = [
  {
    page: "index.tsx",
    files: {
      HELLO: "backend/app.ts",
      CLIENT: "client.ts",
      LOADER: "routes/index.backend.ts",
      PAGE: "routes/index.tsx",
    },
  },
  {
    page: "api.tsx",
    files: { INLINE: "server.ts", CLIENT: "client.ts" },
  },
  {
    page: "types-first.tsx",
    files: { SCHEMA: "schema.ts", ROUTE: "server.ts", CLIENT: "client.ts", OPENAPI: "public.ts" },
  },
  {
    page: "backends.tsx",
    files: {
      BACKEND: "backend/app.ts",
      LOADER: "routes/index.backend.ts",
      WIRE: "backend/server.ts",
      CLIENT: "frontend/sync.ts",
    },
  },
  {
    page: "control-api.tsx",
    files: { SERVER: "control.ts", CLIENT: "client.ts" },
  },
  {
    page: "security.tsx",
    files: { FORM: "listings.ts", FORM_CLIENT: "upload.ts" },
  },
  {
    page: "i18n.tsx",
    files: {
      TRANSLATED_PATHNAMES: "shared/i18n.ts",
      REGISTER_ROUTING: "backend/framework.ts",
      TRANSLATED_DISPATCH: "routes/[...path].backend.ts",
    },
  },
]

export function checkProject(
  dir: string,
  project: DocProject,
  blocks: ReadonlyMap<string, string>,
  options: ts.CompilerOptions,
): void {
  const { page, files } = project
  const names = new Map<string, string>()
  for (const [name, path] of Object.entries(files)) {
    const code = blocks.get(name)
    if (!code?.trim() || /doc-check:\s*skip/.test(code)) {
      throw new Error(`${page} > ${name}: missing or skipped project sample`)
    }
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, code)
    names.set(file, name)
  }

  cpSync(join(import.meta.dir, "fixtures/doc-projects", page.slice(0, -4)), dir, {
    recursive: true,
  })
  const routes = join(dir, "routes")
  if (existsSync(routes)) {
    writeRouteTypes({ appRoot: dir })
    const manifest = generateServerManifest(discoverRoutes(routes), {
      resolve: (file) => `./routes/${file}`,
      clientEntry: "/client.js",
    })
    writeFileSync(join(dir, "server-manifest.ts"), manifest)
  }

  // Route tables and client registrations augment modules globally within a TS program.
  const sources = [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: dir, absolute: true, dot: true })]
  const program = ts.createProgram(sources, {
    ...options,
    rootDirs: [dir, join(dir, ROUTE_TYPES_DIR)],
    jsx: ts.JsxEmit.ReactJSX,
  })
  const failures: string[] = []
  for (const path of sources) {
    const source = program.getSourceFile(path)
    if (!source) throw new Error(`${page}: missing source ${path}`)
    for (const d of [
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    ]) {
      const line = source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1
      const message = ts.flattenDiagnosticMessageText(d.messageText, "\n")
      failures.push(
        `${page} > ${names.get(path) ?? relative(dir, path)}:${line} TS${d.code} ${message}`,
      )
    }
  }
  if (failures.length) throw new Error(failures.join("\n"))

  const result = spawnSync(process.execPath, ["--no-env-file", "smoke.ts"], {
    cwd: dir,
    env: { PATH: process.env.PATH },
    timeout: 20_000,
    stdio: "inherit",
  })
  if (result.error || result.status !== 0) {
    throw new Error(
      `${page}: runtime check failed (${result.error ?? result.signal ?? result.status})`,
    )
  }
}
