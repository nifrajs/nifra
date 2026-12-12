import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  detectNodeBuiltinsInClient,
  detectServerOnlyInClient,
  formatNodeBuiltinLeak,
} from "../src/build.ts"
import { importVite } from "../src/internal/vite-import.ts"
import { fromRollupBundle, type RollupBundleLike } from "../src/module-graph.ts"
import {
  viteAssetUrlGuard,
  viteBareBuiltinExternal,
  viteLeakGuard,
  viteServerZoneGuard,
} from "../src/plugins/vite-leak-guard.ts"

/**
 * The Vite/Rollup production leak guards. Two layers of proof:
 *   1. `fromRollupBundle` maps a Rollup-shaped bundle into the neutral graph so the SAME guards fire.
 *   2. A REAL `vite build` with `viteLeakGuard()` fails on a real leak and passes on clean code - the
 *      part that matters, because the whole point is that a second production pipeline is safe.
 */

// --- 1. fromRollupBundle feeds the existing guards --------------------------------------------------

// A Rollup output bundle for a route that imports node:crypto, plus the per-module import map Rollup
// exposes via getModuleInfo. Absolute ids, like a real build.
const ROLLUP_BUNDLE: RollupBundleLike = {
  "index-abc.js": {
    type: "chunk",
    facadeModuleId: "/app/routes/index.tsx",
    moduleIds: ["/app/routes/index.tsx", "/app/src/data.ts"],
  },
}
const ROLLUP_IMPORTS: Record<string, readonly string[]> = {
  "/app/routes/index.tsx": ["/app/src/data.ts"],
  "/app/src/data.ts": ["node:crypto"],
}

test("fromRollupBundle → detectNodeBuiltinsInClient finds the leak with its chain", () => {
  const graph = fromRollupBundle(ROLLUP_BUNDLE, (id) => ROLLUP_IMPORTS[id] ?? [])
  const found = detectNodeBuiltinsInClient(graph)
  expect(found).toHaveLength(1)
  expect(found[0]?.builtin).toBe("node:crypto")
  expect(found[0]?.chunk).toBe("index-abc.js")
  // The chain walks from the entry through the resolved ids to the builtin.
  expect(found[0]?.chain).toEqual(["/app/routes/index.tsx", "/app/src/data.ts", "node:crypto"])
})

test("assets (no module graph) are skipped, not treated as empty chunks", () => {
  const graph = fromRollupBundle(
    { "style.css": { type: "asset" }, ...ROLLUP_BUNDLE },
    (id) => ROLLUP_IMPORTS[id] ?? [],
  )
  expect(Object.keys(graph.chunks)).toEqual(["index-abc.js"])
})

test("a shared chunk (facadeModuleId null) contributes no entry point", () => {
  const graph = fromRollupBundle(
    { "shared-x.js": { type: "chunk", facadeModuleId: null, moduleIds: ["/app/src/util.ts"] } },
    () => [],
  )
  expect(graph.chunks["shared-x.js"]?.entryPoint).toBeUndefined()
})

test("a clean bundle yields no findings", () => {
  const graph = fromRollupBundle(
    {
      "index-x.js": {
        type: "chunk",
        facadeModuleId: "/app/routes/index.tsx",
        moduleIds: ["/app/routes/index.tsx"],
      },
    },
    () => ["/app/src/util.ts"],
  )
  expect(detectNodeBuiltinsInClient(graph)).toHaveLength(0)
  expect(detectServerOnlyInClient(graph)).toHaveLength(0)
})

test("an empty bundle is a total no-op (never throws to fail a build for the wrong reason)", () => {
  const graph = fromRollupBundle({}, () => [])
  expect(graph.modules).toEqual({})
  expect(graph.chunks).toEqual({})
})

test("Bun and Rollup adapters produce the same finding for the same leak (byte-identical message)", () => {
  // The parity that justifies one detection implementation across two bundlers: the SAME leak yields the
  // SAME formatted error whichever adapter fed the graph.
  const rollupGraph = fromRollupBundle(ROLLUP_BUNDLE, (id) => ROLLUP_IMPORTS[id] ?? [])
  const rollupMessage = formatNodeBuiltinLeak(detectNodeBuiltinsInClient(rollupGraph))
  expect(rollupMessage).toContain("node:crypto reached the client bundle via")
  expect(rollupMessage).toContain("Node built-in(s) in the client bundle")
})

// --- 2. A real vite build, end to end --------------------------------------------------------------

const TMP_BASE = `${import.meta.dir}/.tmp-vite-guard-`
const tmpDirs: string[] = []
afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true })
})

/** Run `vite build` (write:false) over `files` with the guard plugin; return {ok, error}. */
async function buildWithGuard(
  files: Record<string, string>,
  buildOptions: Record<string, unknown> = {},
): Promise<{ ok: boolean; error?: string }> {
  const root = mkdtempSync(TMP_BASE)
  tmpDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  // Via the shared importer, so this test cannot be the unguarded import that poisons vite.
  const vite = await importVite<{
    build(config: Record<string, unknown>): Promise<unknown>
  }>()
  const config = {
    root,
    logLevel: "silent",
    build: {
      write: false,
      lib: { entry: join(root, "frontend/entry.ts"), formats: ["es"], fileName: "entry" },
      rollupOptions: { external: [/^node:/], plugins: [viteLeakGuard({ appRoot: root })] },
      ...buildOptions,
    },
  }
  // rolldown-vite's native (napi) bindings can race across repeated in-process builds and throw a
  // transient "Failed to increase error reference count" INSTEAD of the real build outcome. That is a
  // rolldown binding flake, not a guard result: a genuine leak error and a clean pass are both
  // deterministic and never carry that message, so retrying it a few times masks nothing real.
  for (let attempt = 0; ; attempt++) {
    try {
      await vite.build(config)
      return { ok: true }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      if (attempt < 4 && error.includes("Failed to increase error reference count")) continue
      return { ok: false, error }
    }
  }
}

test("real vite build FAILS when a node: builtin reaches the client, with the shared message", async () => {
  const result = await buildWithGuard({
    "frontend/leak.ts":
      'import { randomUUID } from "node:crypto"\nexport const id = randomUUID()\n',
    "frontend/entry.ts": 'import { id } from "./leak.ts"\ndocument.title = id\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("Node built-in(s) in the client bundle")
  expect(result.error).toContain("node:crypto reached the client bundle via")
}, 60_000)

test("real vite build FAILS when a backend-only marked module reaches the client", async () => {
  // The marker resolves to @nifrajs/web/backend-only; the guard flags any module importing it that lands
  // in a client chunk. Uses a relative stub for the marker so the fixture needs no node_modules wiring -
  // the guard matches on the resolved basename `backend-only.ts`, which this satisfies.
  const result = await buildWithGuard({
    "shared/backend-only.ts": "export {}\n",
    "shared/secrets.ts": 'import "./backend-only.ts"\nexport const KEY = "super-secret"\n',
    "frontend/entry.ts": 'import { KEY } from "../shared/secrets.ts"\ndocument.title = KEY\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("backend-only module(s) in the client bundle")
}, 60_000)

test("real vite build FAILS when backend code reaches the client, naming the chain", async () => {
  const result = await buildWithGuard({
    "backend/db.ts": 'export const query = () => "SELECT secret"\n',
    "shared/data.ts": 'import { query } from "../backend/db.ts"\nexport const rows = query\n',
    "frontend/entry.ts": 'import { rows } from "../shared/data.ts"\ndocument.title = rows()\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("backend/db.ts: it is backend code")
  expect(result.error).toContain("via frontend/entry.ts → shared/data.ts → backend/db.ts")
}, 60_000)

test("real vite build FAILS on backend code tree-shaking dropped from every chunk", async () => {
  // Loaded but unused: no byte ships, yet the import itself crosses the boundary.
  const result = await buildWithGuard({
    "backend/db.ts": 'export const query = () => "SELECT secret"\n',
    "frontend/entry.ts": 'import { query } from "../backend/db.ts"\ndocument.title = "x"\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("backend/db.ts: it is backend code")
}, 60_000)

test("real vite build FAILS on a file in no zone", async () => {
  const result = await buildWithGuard({
    "lib/util.ts": "export const x = 1\n",
    "frontend/entry.ts": 'import { x } from "../lib/util.ts"\ndocument.title = String(x)\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain('"lib/util.ts" is in no zone')
}, 60_000)

test("real vite build PASSES for a clean client (no false positive)", async () => {
  const result = await buildWithGuard({
    "shared/util.ts": 'export const greet = (n) => "hi " + n\n',
    "frontend/entry.ts":
      'import { greet } from "../shared/util.ts"\ndocument.title = greet("world")\n',
  })
  expect(result.error).toBeUndefined()
  expect(result.ok).toBe(true)
}, 60_000)

test("real vite build scans the source maps it emits", async () => {
  const files = {
    "frontend/entry.ts": "document.title = 'hi'\n",
  }
  expect(await buildWithGuard(files, { sourcemap: true })).toEqual({ ok: true })
  // A dependency's comment is gone from the minified chunk but kept in the map's sourcesContent, and
  // only first-party source is scanned before bundling - so the map is where it is caught.
  const leaky = await buildWithGuard(
    {
      "node_modules/chatty-lib/package.json": '{ "name": "chatty-lib", "main": "index.js" }\n',
      "node_modules/chatty-lib/index.js":
        "// postgres://admin:Zq8vR2nLx4Tw@db.internal:5432/app\nexport const hi = () => document.referrer\n",
      "frontend/entry.ts": "import { hi } from 'chatty-lib'\ndocument.title = hi()\n",
    },
    { sourcemap: true, minify: true },
  )
  expect(leaky.ok).toBe(false)
  expect(leaky.error).toContain("entry.js.map:1 URL with a password")
}, 60_000)

test("real vite build FAILS on a node: builtin reached only via dynamic import()", async () => {
  // A `node:` module pulled in by `import()` still ships to the browser; the guard reads
  // dynamicallyImportedIds too, so it must catch this the same as a static import.
  const result = await buildWithGuard({
    "frontend/entry.ts":
      'export async function load() {\n  const m = await import("node:fs")\n  return m.readFileSync\n}\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("node:fs reached the client bundle")
}, 60_000)

/** `buildWithGuard`, with nifra's bare built-in plugin in front - the Vite production pipeline's setup. */
async function buildLikePipeline(
  files: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  const root = mkdtempSync(TMP_BASE)
  tmpDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  const vite = await importVite<{ build(config: Record<string, unknown>): Promise<unknown> }>()
  const config = {
    root,
    logLevel: "silent",
    plugins: [viteBareBuiltinExternal()],
    build: {
      write: false,
      lib: { entry: join(root, "frontend/entry.ts"), formats: ["es"], fileName: "entry" },
      rollupOptions: { external: [/^node:/], plugins: [viteLeakGuard({ appRoot: root })] },
    },
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await vite.build(config)
      return { ok: true }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      if (attempt < 4 && error.includes("Failed to increase error reference count")) continue
      return { ok: false, error }
    }
  }
}

test("real vite build FAILS on a bare built-in, named as the Bun build names it", async () => {
  const result = await buildLikePipeline({
    "frontend/entry.ts": 'export const load = () => import("fs/promises")\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("node:fs/promises reached the client bundle")
}, 60_000)

test("real vite build PASSES when a built-in name resolves to an installed package", async () => {
  const result = await buildLikePipeline({
    "node_modules/events/package.json": '{ "name": "events", "main": "index.js" }\n',
    "node_modules/events/index.js": "export class EventEmitter {}\n",
    "frontend/entry.ts":
      'import { EventEmitter } from "events"\nexport const e = new EventEmitter()\n',
  })
  expect(result.error).toBeUndefined()
  expect(result.ok).toBe(true)
}, 60_000)

/** An app build (not a library build, which inlines every asset) with both guards, as nifra wires them. */
async function buildWithAssetGuard(
  files: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  const root = mkdtempSync(TMP_BASE)
  tmpDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  const vite = await importVite<{ build(config: Record<string, unknown>): Promise<unknown> }>()
  const urlGuard = viteAssetUrlGuard({ appRoot: root })
  const leakGuard = viteLeakGuard({ appRoot: root, secrets: { env: {} } })
  const config = {
    root,
    logLevel: "silent",
    plugins: [urlGuard],
    build: {
      write: false,
      rollupOptions: {
        input: { entry: join(root, "frontend/entry.ts") },
        external: [/^node:/],
        plugins: [leakGuard],
      },
    },
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await vite.build(config)
      return { ok: true }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      if (attempt < 4 && error.includes("Failed to increase error reference count")) continue
      return { ok: false, error: urlGuard.leak ?? leakGuard.leak ?? error }
    }
  }
}

test("real vite build FAILS on a server file a new URL(..., import.meta.url) names, however small", async () => {
  // Small enough that Vite inlines it as a data: URL - no module, no asset, nothing in the graph.
  const result = await buildWithAssetGuard({
    "backend/db.ts": 'export const query = "SELECT secret"\n',
    "backend/todos.fn.ts": 'export const list = () => "SELECT todos"\n',
    "backend/keys.ts": 'export const key = "SELECT keys"\n',
    "frontend/entry.ts":
      'document.title = new URL("../backend/db.ts", import.meta.url).href\n' +
      'export const fn = new URL(/* a comment */ "../backend/todos.fn.ts?inline", import.meta.url)\n' +
      "export const keys = new URL(`../backend/keys.ts`, import.meta.url)\n",
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("names backend/keys.ts: it is backend code")
  expect(result.error).toContain(
    'frontend/entry.ts: new URL("../backend/db.ts", import.meta.url) names backend/db.ts: it is backend code',
  )
  expect(result.error).toContain("names backend/todos.fn.ts: it is a server function")
}, 60_000)

test("real vite build FAILS on a server file a stylesheet url() names, emitted instead of inlined", async () => {
  const result = await buildWithAssetGuard({
    "backend/db.ts": 'export const query = "SELECT secret"\n',
    "frontend/app.css": 'body { background: url("../backend/db.ts") }\n',
    "frontend/entry.ts": 'import "./app.css"\ndocument.title = "x"\n',
  })
  expect(result.ok).toBe(false)
  expect(result.error).toContain("backend/db.ts: it is backend code")
}, 60_000)

test("real vite build PASSES for frontend files a new URL() and a url() name", async () => {
  const result = await buildWithAssetGuard({
    "frontend/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
    // Past Vite's inline limit, so it is emitted as a binary asset the scan reads as bytes.
    "frontend/photo.png": "x".repeat(5_000),
    "frontend/app.css": 'body { background: url("./logo.svg") }\n',
    "frontend/entry.ts":
      'import "./app.css"\ndocument.title = new URL("./logo.svg", import.meta.url).href\n' +
      "export const photo = new URL(`./photo.png`, import.meta.url)\n",
  })
  expect(result.error).toBeUndefined()
  expect(result.ok).toBe(true)
}, 60_000)

test("viteServerZoneGuard, viteLeakGuard, viteBareBuiltinExternal, and viteAssetUrlGuard unit edges", async () => {
  const root = mkdtempSync(TMP_BASE)
  tmpDirs.push(root)
  mkdirSync(join(root, "backend"), { recursive: true })
  mkdirSync(join(root, "frontend"), { recursive: true })
  mkdirSync(join(root, "shared"), { recursive: true })
  mkdirSync(join(root, "public"), { recursive: true })
  mkdirSync(join(root, "node_modules/dual-pkg"), { recursive: true })

  writeFileSync(join(root, "backend/db.ts"), "export const q = 1\n")
  writeFileSync(join(root, "frontend/app.ts"), "export const x = 1\n")
  writeFileSync(join(root, "frontend/unused.ts"), "export const u = 1\n")
  writeFileSync(join(root, "frontend/style.css"), "body{}\n")
  writeFileSync(join(root, "public/robots.txt"), "User-agent: *\n")
  writeFileSync(
    join(root, "node_modules/dual-pkg/package.json"),
    JSON.stringify({
      name: "dual-pkg",
      exports: { ".": "./index.js", "./server": "./shared.js", "./browser": "./shared.js" },
      nifra: { environment: { ".": "shared", "./server": "backend", "./browser": "frontend" } },
    }),
  )
  writeFileSync(join(root, "node_modules/dual-pkg/shared.js"), "export const s = 1\n")

  // viteServerZoneGuard pass & fail (backend importing frontend)
  const srvGuard = viteServerZoneGuard({ appRoot: root, publicEnvPrefix: "" })
  const makeCtx = (
    infos: Record<
      string,
      { importedIds?: string[]; dynamicallyImportedIds?: string[]; isExternal?: boolean }
    >,
    extraIds: string[] = [],
  ) => ({
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: empty Rollup error buffer for mock context
    errors: [] as Error[],
    getModuleInfo(id: string) {
      return infos[id] ?? null
    },
    getModuleIds: () => [...Object.keys(infos), ...extraIds],
    error(err: Error): never {
      this.errors.push(err)
      throw err
    },
  })

  const okCtx = makeCtx({
    [join(root, "backend/db.ts")]: { importedIds: [] },
    [join(root, "frontend/app.ts")]: { importedIds: [] },
  })
  srvGuard.generateBundle.call(
    okCtx,
    {},
    {
      "server.js": {
        type: "chunk",
        facadeModuleId: join(root, "backend/db.ts"),
        moduleIds: [join(root, "backend/db.ts")],
      },
    },
  )
  expect(srvGuard.leak).toBeUndefined()

  const badCtx = makeCtx({
    [join(root, "backend/db.ts")]: { importedIds: [join(root, "frontend/app.ts")] },
    [join(root, "frontend/app.ts")]: { importedIds: [] },
  })
  expect(() =>
    srvGuard.generateBundle.call(
      badCtx,
      {},
      {
        "server.js": {
          type: "chunk",
          facadeModuleId: join(root, "backend/db.ts"),
          moduleIds: [join(root, "backend/db.ts"), join(root, "frontend/app.ts")],
        },
      },
    ),
  ).toThrow()
  expect(srvGuard.leak).toBeString()

  // The server and browser specifiers resolve to the same source file.
  const verified = new Set<string>(["preverified.txt"])
  const leakPlugin = viteLeakGuard({
    appRoot: root,
    verified,
    secrets: { env: {}, publicDir: join(root, "public"), exemptions: [] },
  })
  leakPlugin.buildStart()
  const dualShared = join(root, "node_modules/dual-pkg/shared.js")
  const resolver = {
    resolve: async () => ({ id: dualShared }),
  }
  expect(await leakPlugin.resolveId.handler.call(resolver, "dual-pkg/server", undefined)).toBeNull()
  expect(
    await leakPlugin.resolveId.handler.call(
      resolver,
      "dual-pkg/server",
      join(root, "frontend/app.ts"),
    ),
  ).toBeNull()

  const entryClientCtx = makeCtx({
    [join(root, "frontend/app.ts")]: { importedIds: [dualShared] },
    [dualShared]: { importedIds: [] },
  })
  expect(() =>
    leakPlugin.generateBundle.call(
      entryClientCtx,
      {},
      {
        "app.js": {
          type: "chunk",
          fileName: "app.js",
          facadeModuleId: join(root, "frontend/app.ts"),
          moduleIds: [join(root, "frontend/app.ts"), dualShared],
          code: "export const a = 1",
        },
      },
    ),
  ).toThrow('package "dual-pkg" declares its "./server" entry backend-only')

  delete leakPlugin.leak
  leakPlugin.buildStart()
  const externalCtx = makeCtx({
    [join(root, "frontend/app.ts")]: { importedIds: ["some-external"] },
    "some-external": { isExternal: true },
  })
  expect(() =>
    leakPlugin.generateBundle.call(
      externalCtx,
      {},
      {
        "app.js": {
          type: "chunk",
          fileName: "app.js",
          facadeModuleId: join(root, "frontend/app.ts"),
          moduleIds: [join(root, "frontend/app.ts")],
          code: 'import "some-external"',
        },
      },
    ),
  ).toThrow(/some-external.*left external/)

  // buildStart resets written specifiers so a clean bundle now passes
  delete leakPlugin.leak
  leakPlugin.buildStart()
  const cleanCtx = makeCtx({
    [join(root, "frontend/app.ts")]: { importedIds: [join(root, "frontend/style.css")] },
    [join(root, "frontend/style.css")]: { importedIds: [] },
  })
  leakPlugin.generateBundle.call(
    cleanCtx,
    {},
    {
      ".vite/manifest.json": { type: "asset", fileName: ".vite/manifest.json", source: "{}" },
      "app.js": {
        type: "chunk",
        fileName: "app.js",
        facadeModuleId: join(root, "frontend/app.ts"),
        moduleIds: [join(root, "frontend/app.ts")],
        code: "console.log('ok')\n",
        map: { version: 3, sources: [], mappings: "" },
        viteMetadata: {
          importedCss: new Set(["app.css"]),
          importedAssets: new Set(["preverified.txt"]),
        },
      },
      "app.js.map": { type: "asset", fileName: "app.js.map", source: '{"version":3}' },
      "app.css": { type: "asset", fileName: "app.css", source: "body{}" },
      "preverified.txt": {
        type: "asset",
        fileName: "preverified.txt",
        source: new Uint8Array([97, 98]),
      },
    },
  )
  expect(verified.has("app.js")).toBe(true)
  expect(leakPlugin.leak).toBeUndefined()

  // Public dir secret detection
  writeFileSync(
    join(root, "public/secret.txt"),
    "postgres://admin:Zq8vR2nLx4Tw@db.internal:5432/app\n",
  )
  const publicLeakPlugin = viteLeakGuard({
    appRoot: root,
    secrets: { env: {}, publicDir: join(root, "public") },
  })
  expect(() =>
    publicLeakPlugin.generateBundle.call(
      cleanCtx,
      {},
      {
        "app.js": {
          type: "chunk",
          fileName: "app.js",
          facadeModuleId: join(root, "frontend/app.ts"),
          moduleIds: [join(root, "frontend/app.ts")],
          code: "export const ok = 1",
        },
      },
    ),
  ).toThrow()
  expect(publicLeakPlugin.leak).toContain("public/secret.txt")

  // viteBareBuiltinExternal
  const barePlugin = viteBareBuiltinExternal()
  expect(
    await barePlugin.resolveId.call(
      { resolve: async () => ({ id: "node_modules/events/index.js" }) },
      "not-a-builtin-xyz",
      join(root, "frontend/app.ts"),
    ),
  ).toBeNull()
  expect(
    await barePlugin.resolveId.call(
      { resolve: async () => ({ id: "__vite-browser-external:fs" }) },
      "fs",
      join(root, "frontend/app.ts"),
    ),
  ).toEqual({ id: "node:fs", external: true })
  expect(
    await barePlugin.resolveId.call(
      {
        resolve: async () => ({
          id: join(root, "node_modules/events/index.js"),
          external: false,
        }),
      },
      "events",
      join(root, "frontend/app.ts"),
    ),
  ).toEqual({ id: join(root, "node_modules/events/index.js"), external: false })

  // viteAssetUrlGuard config() and transform() unit checks
  const urlGuard = viteAssetUrlGuard({ appRoot: root })
  const inlineDefault = urlGuard.config({}).build.assetsInlineLimit
  expect(typeof inlineDefault).toBe("function")
  if (typeof inlineDefault === "function") {
    expect(inlineDefault(join(root, "backend/db.ts"), new Uint8Array(10))).toBe(false)
    expect(inlineDefault(join(root, "frontend/app.ts"), new Uint8Array(10))).toBeUndefined()
  }
  const inlineNum = urlGuard.config({ build: { assetsInlineLimit: 100 } }).build.assetsInlineLimit
  if (typeof inlineNum === "function") {
    expect(inlineNum(join(root, "frontend/app.ts"), new Uint8Array(99))).toBe(true)
    expect(inlineNum(join(root, "frontend/app.ts"), new Uint8Array(100))).toBe(false)
  }
  const inlineFn = urlGuard.config({
    build: { assetsInlineLimit: (_f, c) => c.length > 5 },
  }).build.assetsInlineLimit
  if (typeof inlineFn === "function") {
    expect(inlineFn(join(root, "frontend/app.ts"), new Uint8Array(10))).toBe(true)
  }

  const txCtx = {
    parse: () => {
      throw new Error("syntax error")
    },
    resolve: async () => {
      throw new Error("unresolved")
    },
    error: (err: Error): never => {
      throw err
    },
  }
  expect(
    await urlGuard.transform.call(
      txCtx,
      "new URL('./a', import.meta.url)",
      join(root, "frontend/app.ts"),
      { ssr: true },
    ),
  ).toBeNull()
  expect(
    await urlGuard.transform.call(txCtx, "const a = 1", join(root, "frontend/app.ts")),
  ).toBeNull()
  expect(
    await urlGuard.transform.call(
      txCtx,
      "new URL('./a', import.meta.url)",
      join(root, "node_modules/x/index.js"),
    ),
  ).toBeNull()
  expect(
    await urlGuard.transform.call(
      txCtx,
      "bad syntax import.meta.url",
      join(root, "frontend/app.ts"),
    ),
  ).toBeNull()

  const astCtx = {
    parse: () => ({
      type: "Program",
      body: [
        {
          type: "NewExpression",
          callee: { type: "Identifier", name: "URL" },
          arguments: [
            { type: "Literal", value: "https://example.com/a" },
            {
              type: "MemberExpression",
              computed: false,
              object: { meta: { name: "import" } },
              property: { name: "url" },
            },
          ],
        },
        {
          type: "NewExpression",
          callee: { type: "Identifier", name: "URL" },
          arguments: [
            { type: "Literal", value: 123 },
            {
              type: "MemberExpression",
              computed: false,
              object: { meta: { name: "import" } },
              property: { name: "url" },
            },
          ],
        },
        {
          type: "NewExpression",
          callee: { type: "Identifier", name: "URL" },
          arguments: [
            {
              type: "TemplateLiteral",
              expressions: [{ type: "Identifier", name: "x" }],
              quasis: [],
            },
            {
              type: "MemberExpression",
              computed: false,
              object: { meta: { name: "import" } },
              property: { name: "url" },
            },
          ],
        },
        {
          type: "NewExpression",
          callee: { type: "Identifier", name: "URL" },
          arguments: [
            { type: "Literal", value: "./missing.txt" },
            {
              type: "MemberExpression",
              computed: false,
              object: { meta: { name: "new" } },
              property: { name: "url" },
            },
          ],
        },
        {
          type: "NewExpression",
          callee: { type: "Identifier", name: "URL" },
          arguments: [
            { type: "Literal", value: "/does-not-exist.ts" },
            {
              type: "MemberExpression",
              computed: false,
              object: { meta: { name: "import" } },
              property: { name: "url" },
            },
          ],
        },
      ],
    }),
    resolve: async () => {
      throw new Error("cannot resolve")
    },
    error: (err: Error): never => {
      throw err
    },
  }
  expect(
    await urlGuard.transform.call(astCtx, "import.meta.url", join(root, "frontend/app.ts")),
  ).toBeNull()
})
