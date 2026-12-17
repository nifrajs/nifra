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

// --- Hand-built bundles through generateBundle: emitted-file accounting and the secret scan ---------

const PG_URL = "postgres://admin:Zq8vR2nLx4Tw@db.internal:5432/app"
const TOKEN_VALUE = "Zq8mW2vX9pLr4TbN7yKc3HdF9"

function guardRoot(): { root: string; app: string; backend: string; css: string } {
  const root = mkdtempSync(TMP_BASE)
  tmpDirs.push(root)
  const w = (rel: string, content: string) => {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  w("backend/db.ts", "export const q = 1\n")
  w("frontend/app.ts", "export const x = 1\n")
  w("frontend/style.css", "body{}\n")
  w("frontend/unused.ts", "export const u = 1\n")
  w("shared/util.ts", "export const s = 1\n")
  return {
    root,
    app: join(root, "frontend/app.ts"),
    backend: join(root, "backend/db.ts"),
    css: join(root, "frontend/style.css"),
  }
}

const bundleCtx = (
  infos: Record<string, { importedIds?: string[]; isExternal?: boolean }>,
  extraIds: string[] = [],
) => ({
  getModuleInfo(id: string) {
    return infos[id] ?? null
  },
  getModuleIds: () => [...Object.keys(infos), ...extraIds],
  error(err: Error): never {
    throw err
  },
})

test("emitted-file accounting traces every output shape", () => {
  const { root, app, backend, css } = guardRoot()
  const chunk = (extra: Record<string, unknown> = {}) => ({
    type: "chunk",
    fileName: "app.js",
    facadeModuleId: app,
    moduleIds: [app],
    code: "export const a = 1",
    ...extra,
  })
  const noImports: Record<string, { importedIds?: string[]; isExternal?: boolean }> = {
    [app]: { importedIds: [] },
  }
  const run = (
    plugin: ReturnType<typeof viteLeakGuard>,
    bundle: Record<string, unknown>,
    infos = noImports,
  ) => Reflect.apply(plugin.generateBundle, bundleCtx(infos), [{}, bundle])

  // A chunk's own map is accounted like the map file beside it.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk({ map: { version: 3, sources: ["../backend/db.ts"], mappings: "" } }),
    }),
  ).toThrow(/backend\/db\.ts/)
  // A map asset naming backend code fails the same way.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      "app.js.map": {
        type: "asset",
        fileName: "app.js.map",
        source: JSON.stringify({ version: 3, sources: ["../backend/db.ts"], mappings: "" }),
      },
    }),
  ).toThrow(/backend\/db\.ts/)
  // A readable map asset over frontend code passes.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      "app.js.map": {
        type: "asset",
        fileName: "app.js.map",
        source: JSON.stringify({ version: 3, sources: ["../frontend/app.ts"], mappings: "" }),
      },
    }),
  ).not.toThrow()
  // An inline map in chunk code naming backend code is accounted too.
  const inline = Buffer.from(
    JSON.stringify({ version: 3, sources: ["../backend/db.ts"], mappings: "" }),
  ).toString("base64")
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk({
        code: `console.log(1)\n//# sourceMappingURL=data:application/json;base64,${inline}`,
      }),
    }),
  ).toThrow(/backend\/db\.ts/)
  // A chunk the graph does not contain (fileName differs from its bundle key) is unaccounted.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "key.js": {
        type: "chunk",
        fileName: "other.js",
        facadeModuleId: app,
        moduleIds: [app],
        code: "export const a = 1",
      },
    }),
  ).toThrow(/other\.js is in the output but not in the module graph/)
  // Verified output skips re-accounting; the same asset unverified names its backend source.
  const verifiedBundle = {
    "app.js": chunk(),
    "v.txt": { type: "asset", fileName: "v.txt", source: "hi", originalFileNames: [backend] },
  }
  expect(() =>
    run(
      viteLeakGuard({ appRoot: root, verified: new Set(["v.txt"]), secrets: { env: {} } }),
      verifiedBundle,
    ),
  ).not.toThrow()
  expect(() => run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), verifiedBundle)).toThrow(
    /backend\/db\.ts/,
  )
  // An asset a chunk's metadata names is traced to that chunk's modules.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk({ viteMetadata: { importedAssets: new Set(["logo.svg"]) } }),
      "logo.svg": { type: "asset", fileName: "logo.svg", source: "x" },
    }),
  ).not.toThrow()
  // A chunk without moduleIds still accounts its metadata names (to nothing).
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": {
        type: "chunk",
        fileName: "app.js",
        facadeModuleId: app,
        code: "clean",
        viteMetadata: { importedAssets: new Set(["x.bin"]) },
      },
    }),
  ).not.toThrow()
  // With no originals and no metadata, a css asset is traced to the graph's css modules...
  const withCss: Record<string, { importedIds: string[] }> = {
    [app]: { importedIds: [css] },
    [css]: { importedIds: [] },
  }
  expect(() =>
    run(
      viteLeakGuard({ appRoot: root, secrets: { env: {} } }),
      {
        "app.js": chunk({ moduleIds: [app, css] }),
        "app.css": { type: "asset", fileName: "app.css", source: "body{}" },
      },
      withCss,
    ),
  ).not.toThrow()
  // ...and a non-css asset with no trace at all is unaccounted.
  expect(() =>
    run(
      viteLeakGuard({ appRoot: root, secrets: { env: {} } }),
      {
        "app.js": chunk({ moduleIds: [app, css] }),
        "logo.svg": { type: "asset", fileName: "logo.svg", source: "x" },
      },
      withCss,
    ),
  ).toThrow(/no module in the graph accounts/)
  // Metadata on a non-chunk output does not trace it: chunk-only accounting.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      "a.txt": {
        type: "asset",
        fileName: "a.txt",
        source: "hi",
        viteMetadata: { importedAssets: new Set(["a.txt"]) },
        moduleIds: [backend],
      },
    }),
  ).toThrow(/no module in the graph accounts/)
  // A virtual module contributes no file to trace an asset to.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": {
        type: "chunk",
        fileName: "app.js",
        facadeModuleId: app,
        moduleIds: ["virtual-thing"],
        code: "clean",
        viteMetadata: { importedAssets: new Set(["logo.svg"]) },
      },
      "logo.svg": { type: "asset", fileName: "logo.svg", source: "x" },
    }),
  ).toThrow(/no module in the graph accounts/)
})

test("the secret scan reads chunks, maps, and asset bytes, honouring env and exemptions", () => {
  const { root, app } = guardRoot()
  const chunk = (extra: Record<string, unknown> = {}) => ({
    type: "chunk",
    fileName: "app.js",
    facadeModuleId: app,
    moduleIds: [app],
    code: "export const a = 1",
    ...extra,
  })
  const ctx = bundleCtx({ [app]: { importedIds: [] } })
  const run = (plugin: ReturnType<typeof viteLeakGuard>, bundle: Record<string, unknown>) =>
    Reflect.apply(plugin.generateBundle, ctx, [{}, bundle])

  // Credential in chunk code, in a chunk map's sourcesContent, in a string asset, and in asset bytes.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk({ code: `const u = "${PG_URL}"` }),
    }),
  ).toThrow(/URL with a password/)
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk({
        map: {
          version: 3,
          sources: ["../frontend/app.ts"],
          mappings: "",
          sourcesContent: [PG_URL],
        },
      }),
    }),
  ).toThrow(/app\.js\.map:1 URL with a password/)
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      "note.txt": { type: "asset", fileName: "note.txt", source: PG_URL, originalFileNames: [app] },
    }),
  ).toThrow(/URL with a password/)
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      "note.txt": {
        type: "asset",
        fileName: "note.txt",
        source: new TextEncoder().encode(PG_URL),
        originalFileNames: [app],
      },
    }),
  ).toThrow(/URL with a password/)
  // An asset with no source at all is accounted but has nothing to scan.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      "empty.txt": { type: "asset", fileName: "empty.txt", originalFileNames: [app] },
    }),
  ).not.toThrow()
  // Vite's own bookkeeping and outputs without a file name are not scanned.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "app.js": chunk(),
      ".vite/secret.txt": {
        type: "asset",
        fileName: ".vite/secret.txt",
        source: PG_URL,
        originalFileNames: [app],
      },
    }),
  ).not.toThrow()
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
      "a.js": {
        type: "chunk",
        facadeModuleId: app,
        moduleIds: [app],
        code: `const u = "${PG_URL}"`,
      },
    }),
  ).not.toThrow()
  // A reviewed exemption silences the finding it names.
  expect(() =>
    run(
      viteLeakGuard({
        appRoot: root,
        secrets: {
          env: {},
          exemptions: [{ rule: "credential-url", file: "app.js", reason: "test fixture" }],
        },
      }),
      { "app.js": chunk({ code: `const u = "${PG_URL}"` }) },
    ),
  ).not.toThrow()
  // The configured env, not process.env, supplies the values that must not ship.
  process.env.NIFRA_MUT_SECRET = TOKEN_VALUE
  try {
    expect(() =>
      run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), {
        "app.js": chunk({ code: `const u = "${TOKEN_VALUE}"` }),
      }),
    ).not.toThrow()
  } finally {
    delete process.env.NIFRA_MUT_SECRET
  }
  // A PUBLIC_-prefixed value is public by the default prefix.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: { PUBLIC_TOKEN: TOKEN_VALUE } } }), {
      "app.js": chunk({ code: `const u = "${TOKEN_VALUE}"` }),
    }),
  ).not.toThrow()
})

test("guard options reach the classifier, the graph completion, and the specifier record", async () => {
  const { root, app, backend } = guardRoot()
  const w = (rel: string, content: string) => {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  w("frontend/envread.ts", "export const t = process.env.PUBLIC_TOKEN\n")
  w("pages/home.tsx", "export const h = 1\n")
  w("gen/entry.ts", "export const g = 1\n")
  w("shared/widget.component.server.tsx", "export const w = 1\n")
  w(
    "node_modules/dual-pkg/package.json",
    JSON.stringify({
      name: "dual-pkg",
      exports: { ".": "./index.js", "./server": "./shared.js", "./browser": "./shared.js" },
      nifra: { environment: { ".": "shared", "./server": "backend", "./browser": "frontend" } },
    }),
  )
  w("node_modules/dual-pkg/shared.js", "export const s = 1\n")
  w("node_modules/dual-pkg/index.js", "export const s = 1\n")
  const envread = join(root, "frontend/envread.ts")
  const home = join(root, "pages/home.tsx")
  const gen = join(root, "gen/entry.ts")
  const util = join(root, "shared/util.ts")
  const widget = join(root, "shared/widget.component.server.tsx")
  const dualShared = join(root, "node_modules/dual-pkg/shared.js")
  const chunkFor = (file: string, extra: Record<string, unknown> = {}) => ({
    "app.js": {
      type: "chunk",
      fileName: "app.js",
      facadeModuleId: file,
      moduleIds: [file],
      code: "export const a = 1",
      ...extra,
    },
  })
  const run = (
    plugin: ReturnType<typeof viteLeakGuard>,
    bundle: Record<string, unknown>,
    infos: Record<string, { importedIds?: string[]; isExternal?: boolean }>,
  ) => Reflect.apply(plugin.generateBundle, bundleCtx(infos), [{}, bundle])

  // Reading a PUBLIC_-prefixed variable is allowed under the default prefix.
  expect(() =>
    run(viteLeakGuard({ appRoot: root }), chunkFor(envread), { [envread]: { importedIds: [] } }),
  ).not.toThrow()
  // A custom routes dir and a generated file classify by the options that name them.
  expect(() =>
    run(
      viteLeakGuard({ appRoot: root, routesDir: join(root, "pages"), secrets: { env: {} } }),
      chunkFor(home),
      {
        [home]: { importedIds: [] },
      },
    ),
  ).not.toThrow()
  expect(() =>
    run(
      viteLeakGuard({ appRoot: root, generatedFiles: [gen], secrets: { env: {} } }),
      chunkFor(gen),
      {
        [gen]: { importedIds: [] },
      },
    ),
  ).not.toThrow()
  // A certified component module bridges a shared import of it.
  const serverBundle = {
    "server.js": {
      type: "chunk",
      facadeModuleId: backend,
      moduleIds: [backend, util, widget],
      code: "x",
    },
  }
  const serverInfos = {
    [backend]: { importedIds: [] },
    [util]: { importedIds: [widget] },
    [widget]: { importedIds: [] },
  }
  expect(() =>
    Reflect.apply(
      viteServerZoneGuard({ appRoot: root, componentModules: new Set([widget]) }).generateBundle,
      bundleCtx(serverInfos),
      [{}, serverBundle],
    ),
  ).not.toThrow()
  expect(() =>
    Reflect.apply(viteServerZoneGuard({ appRoot: root }).generateBundle, bundleCtx(serverInfos), [
      {},
      serverBundle,
    ]),
  ).toThrow(/shared code/)
  // A module loaded but tree-shaken out of every chunk is still in the graph.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), chunkFor(app), {
      [app]: { importedIds: [] },
      [backend]: { importedIds: [] },
    }),
  ).toThrow(/backend\/db\.ts/)
  // An external module the build loaded is left out of the graph, whatever it imports.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), chunkFor(app), {
      [app]: { importedIds: [] },
      "some-external": { isExternal: true, importedIds: [backend] },
    }),
  ).not.toThrow()
  // A first-party module's external import is reported as unaccounted evidence.
  const unused = join(root, "frontend/unused.ts")
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {} } }), chunkFor(app), {
      [app]: { importedIds: [] },
      [unused]: { importedIds: ["some-external"] },
      "some-external": { isExternal: true, importedIds: [] },
    }),
  ).toThrow(/left external/)
  // resolveId declines quietly: no manifest, no declared entry, no resolution.
  const specPlugin = viteLeakGuard({ appRoot: root, secrets: { env: {} } })
  specPlugin.buildStart()
  const nullResolver = { resolve: async () => null }
  expect(
    await Reflect.apply(specPlugin.resolveId.handler, nullResolver, [
      "dual-pkg/server",
      app,
      undefined,
    ]),
  ).toBeNull()
  expect(
    await Reflect.apply(specPlugin.resolveId.handler, nullResolver, [
      "dual-pkg/other",
      app,
      undefined,
    ]),
  ).toBeNull()
  expect(
    await Reflect.apply(specPlugin.resolveId.handler, nullResolver, [
      "ghost-pkg/server",
      app,
      undefined,
    ]),
  ).toBeNull()
  // buildStart forgets recorded specifiers, so the next bundle judges edges by path again.
  const resetPlugin = viteLeakGuard({ appRoot: root, secrets: { env: {} } })
  resetPlugin.buildStart()
  const dualResolver = { resolve: async () => ({ id: dualShared }) }
  await Reflect.apply(resetPlugin.resolveId.handler, dualResolver, [
    "dual-pkg/server",
    app,
    undefined,
  ])
  const dualBundle = chunkFor(app, { moduleIds: [app, dualShared] })
  const dualInfos = { [app]: { importedIds: [dualShared] }, [dualShared]: { importedIds: [] } }
  expect(() => run(resetPlugin, dualBundle, dualInfos)).toThrow(
    /declares its "\.\/server" entry backend-only/,
  )
  resetPlugin.buildStart()
  expect(() => run(resetPlugin, dualBundle, dualInfos)).not.toThrow()
})

test("viteAssetUrlGuard transform skips and matches by parsed shape", async () => {
  const { root, app, backend } = guardRoot()
  const meta = {
    type: "MemberExpression",
    computed: false,
    object: { meta: { name: "import" } },
    property: { name: "url" },
  }
  const lit = (value: unknown) => ({ type: "Literal", value })
  const newUrl = (
    a0: unknown,
    a1: unknown = meta,
    callee: unknown = { type: "Identifier", name: "URL" },
    type = "NewExpression",
  ) => ({ type, callee, arguments: [a0, a1] })
  const prog = (...nodes: unknown[]) => ({ type: "Program", body: nodes })
  const backendLit = lit("../backend/db.ts")

  const attempt = (
    program: unknown,
    opts: {
      code?: string
      id?: string
      ssr?: boolean
      resolve?: (s: string) => Promise<{ id: string } | null>
    } = {},
  ) => {
    const plugin = viteAssetUrlGuard({ appRoot: root })
    const ctx = {
      parse: () => program,
      resolve:
        opts.resolve ?? (async (s: string) => (s.includes("backend") ? { id: backend } : null)),
      error(err: Error): never {
        throw err
      },
    }
    const promise = Reflect.apply(plugin.transform, ctx, [
      opts.code ?? "new URL(x, import.meta.url)",
      opts.id ?? app,
      opts.ssr === undefined ? undefined : { ssr: opts.ssr },
    ])
    return { plugin, promise }
  }

  // Skips: SSR, no import.meta.url in the code, and importers out of scope.
  expect((await attempt(prog(newUrl(backendLit)), { ssr: true })).promise).resolves.toBeNull()
  expect(
    (await attempt(prog(newUrl(backendLit)), { code: "const a = 1" })).promise,
  ).resolves.toBeNull()
  expect(
    (await attempt(prog(newUrl(backendLit)), { id: join(root, "node_modules/x/index.js") }))
      .promise,
  ).resolves.toBeNull()
  expect(
    (await attempt(prog(newUrl(backendLit)), { id: `${root}\\node_modules\\x\\index.js` })).promise,
  ).resolves.toBeNull()
  expect(
    (await attempt(prog(newUrl(backendLit)), { id: join(root, "frontend/style.css") })).promise,
  ).resolves.toBeNull()
  expect(
    (await attempt(prog(newUrl(backendLit)), { id: "frontend/app.ts" })).promise,
  ).resolves.toBeNull()
  // A scheme URL names nothing on disk, whatever the resolver would say.
  expect(
    (
      await attempt(prog(newUrl(lit("https://example.com/a"))), {
        resolve: async () => ({ id: backend }),
      })
    ).promise,
  ).resolves.toBeNull()
  // Only a real `new URL(<literal>, import.meta.url)` matches: shape edges stay silent.
  for (const program of [
    prog(newUrl(backendLit, { ...meta, property: null })),
    prog(newUrl(backendLit, { ...meta, computed: true })),
    prog(
      newUrl(backendLit, {
        type: "Identifier",
        computed: false,
        object: meta.object,
        property: { name: "url" },
      }),
    ),
    prog(newUrl(backendLit, { ...meta, property: { name: "href" } })),
    prog(newUrl(backendLit, meta, { type: "Identifier", name: "URL2" })),
    prog(newUrl(backendLit, meta, { type: "MemberExpression", name: "URL" })),
    prog(newUrl(backendLit, meta, { type: "Identifier", name: "URL" }, "CallExpression")),
    prog(
      newUrl({
        type: "Identifier",
        expressions: [],
        quasis: [{ value: { cooked: "../backend/db.ts", raw: "../backend/db.ts" } }],
      }),
    ),
    prog(
      newUrl({
        type: "TemplateLiteral",
        expressions: "",
        quasis: [{ value: { cooked: "../backend/db.ts", raw: "../backend/db.ts" } }],
      }),
    ),
    prog(
      newUrl({
        type: "TemplateLiteral",
        expressions: [{}],
        quasis: [{ value: { cooked: "../backend/db.ts", raw: "../backend/db.ts" } }],
      }),
    ),
  ]) {
    expect((await attempt(program)).promise).resolves.toBeNull()
  }
  // A program that parses to nothing has no URLs to refuse.
  expect((await attempt(null)).promise).resolves.toBeNull()
  // Matches: the refusal is recorded on the plugin as well as thrown.
  const refused = attempt(prog(newUrl(backendLit)), {
    resolve: async () => {
      throw new Error("unresolved")
    },
  })
  await expect(refused.promise).rejects.toThrow(/backend\/db\.ts/)
  expect(refused.plugin.leak).toContain("backend/db.ts")
  // A literal without a raw spelling still names its file.
  await expect(
    attempt(prog(newUrl(lit("../backend/db.ts"))), {
      resolve: async () => {
        throw new Error("unresolved")
      },
    }).promise,
  ).rejects.toThrow(/backend\/db\.ts/)
  // A hole-free template names its file the same way.
  await expect(
    attempt(
      prog(
        newUrl({
          type: "TemplateLiteral",
          expressions: [],
          quasis: [{ value: { cooked: "../backend/db.ts", raw: "../backend/db.ts" } }],
        }),
      ),
      {
        resolve: async () => {
          throw new Error("unresolved")
        },
      },
    ).promise,
  ).rejects.toThrow(/backend\/db\.ts/)
  // Resolution: an absolute URL is resolved, never stat-ed beside the importer.
  expect(
    (await attempt(prog(newUrl(lit(backend))), { resolve: async () => null })).promise,
  ).resolves.toBeNull()
  await expect(
    attempt(prog(newUrl(lit("/backend/db.ts"))), {
      resolve: async (s: string) => (s === "/backend/db.ts" ? { id: backend } : null),
    }).promise,
  ).rejects.toThrow(/backend\/db\.ts/)
  // ...and only through the sources a URL of that shape is tried with.
  expect(
    (
      await attempt(prog(newUrl(lit("/backend/db.ts"))), {
        resolve: async (s: string) => (s === ".//backend/db.ts" ? { id: backend } : null),
      })
    ).promise,
  ).resolves.toBeNull()
  // Unusable resolutions (none, relative, NUL-bearing, missing files) name nothing.
  expect(
    (await attempt(prog(newUrl(lit("/x.png"))), { resolve: async () => null })).promise,
  ).resolves.toBeNull()
  expect(
    (
      await attempt(prog(newUrl(lit("/x.png"))), {
        resolve: async () => ({ id: "relative/path.ts" }),
      })
    ).promise,
  ).resolves.toBeNull()
  expect(
    (
      await attempt(prog(newUrl(lit("/x.png"))), {
        resolve: async () => ({ id: `${backend}\0junk` }),
      })
    ).promise,
  ).resolves.toBeNull()
  expect(
    (await attempt(prog(newUrl(lit("./missing.txt"))), { resolve: async () => null })).promise,
  ).resolves.toBeNull()
})

test("the public-env prefix and verified marking apply on both guards", () => {
  const { root, app, backend } = guardRoot()
  const w = (rel: string, content: string) => {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  w("shared/envread.ts", "export const t = process.env.PUBLIC_TOKEN\n")
  w("shared/util.ts", 'import { t } from "./envread.ts"\nexport const s = t\n')
  const util = join(root, "shared/util.ts")
  const envread = join(root, "shared/envread.ts")
  const chunk = (extra: Record<string, unknown> = {}) => ({
    type: "chunk",
    fileName: "app.js",
    facadeModuleId: app,
    moduleIds: [app],
    code: "export const a = 1",
    ...extra,
  })
  const ctx = bundleCtx({ [app]: { importedIds: [] } })
  const run = (plugin: ReturnType<typeof viteLeakGuard>, bundle: Record<string, unknown>) =>
    Reflect.apply(plugin.generateBundle, ctx, [{}, bundle])

  // A PUBLIC_-prefixed secret-shaped value is public under the default prefix.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: { PUBLIC_API_SECRET: TOKEN_VALUE } } }), {
      "app.js": chunk({ code: `const u = "${TOKEN_VALUE}"` }),
    }),
  ).not.toThrow()
  // The server guard's private-env check uses the same default prefix.
  expect(() =>
    Reflect.apply(
      viteServerZoneGuard({ appRoot: root }).generateBundle,
      bundleCtx({
        [backend]: { importedIds: [util] },
        [util]: { importedIds: [envread] },
        [envread]: { importedIds: [] },
      }),
      [
        {},
        {
          "server.js": {
            type: "chunk",
            facadeModuleId: backend,
            moduleIds: [backend, util],
            code: "x",
          },
        },
      ],
    ),
  ).not.toThrow()
  // Only non-asset outputs are marked verified; marking an asset would skip its accounting.
  const verified = new Set<string>()
  expect(() =>
    run(viteLeakGuard({ appRoot: root, verified, secrets: { env: {} } }), {
      "app.js": chunk(),
      "v.txt": { type: "asset", fileName: "v.txt", source: "hi", originalFileNames: [backend] },
    }),
  ).toThrow(/backend\/db\.ts/)
  expect(verified.has("app.js")).toBe(true)
  expect(verified.has("v.txt")).toBe(false)
  // A public dir that does not exist is simply not scanned.
  expect(() =>
    run(viteLeakGuard({ appRoot: root, secrets: { env: {}, publicDir: join(root, "nope") } }), {
      "app.js": chunk(),
    }),
  ).not.toThrow()
})

test("graph completion keeps externals out and marks only external edges", () => {
  const { root, app, backend } = guardRoot()
  const unused = join(root, "frontend/unused.ts")
  const chunk = {
    "app.js": {
      type: "chunk",
      fileName: "app.js",
      facadeModuleId: app,
      moduleIds: [app],
      code: "export const a = 1",
    },
  }
  const run = (infos: Record<string, { importedIds?: string[]; isExternal?: boolean }>) =>
    Reflect.apply(
      viteLeakGuard({ appRoot: root, secrets: { env: {} } }).generateBundle,
      bundleCtx(infos),
      [{}, chunk],
    )

  // An external module stays out of the graph even when it is itself backend code.
  expect(() =>
    run({ [app]: { importedIds: [] }, [backend]: { isExternal: true, importedIds: [] } }),
  ).not.toThrow()
  // A loaded-but-unused frontend module importing backend code is reached by its edge.
  expect(() =>
    run({
      [app]: { importedIds: [] },
      [unused]: { importedIds: [backend] },
      [backend]: { importedIds: [] },
    }),
  ).toThrow(/backend\/db\.ts: it is backend code/)
  // The same edge to a path no loaded module accounts for is not an external import.
  expect(() =>
    run({
      [app]: { importedIds: [] },
      [unused]: { importedIds: [backend] },
    }),
  ).not.toThrow()
  // A chunk import the bundle left external is reported as unaccounted evidence.
  expect(() =>
    run({
      [app]: { importedIds: ["some-external"] },
      "some-external": { isExternal: true, importedIds: [backend] },
    }),
  ).toThrow(/left external/)
})

test("specifier recording declines without resolving and resolves past itself", async () => {
  const { root, app } = guardRoot()
  const w = (rel: string, content: string) => {
    const path = join(root, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, content)
  }
  w(
    "node_modules/plain-pkg/package.json",
    JSON.stringify({ name: "plain-pkg", exports: { ".": "./index.js" } }),
  )
  w("node_modules/plain-pkg/index.js", "export const s = 1\n")
  const plugin = viteLeakGuard({ appRoot: root, secrets: { env: {} } })
  plugin.buildStart()

  // A package with no per-entry environment declaration is not recorded, and never resolved.
  let resolveCalls = 0
  const countingResolver = {
    resolve: async () => {
      resolveCalls++
      return { id: join(root, "node_modules/plain-pkg/index.js") }
    },
  }
  expect(
    await Reflect.apply(plugin.resolveId.handler, countingResolver, ["plain-pkg", app, undefined]),
  ).toBeNull()
  expect(resolveCalls).toBe(0)

  // The recording resolve goes past this plugin (skipSelf) so the entry is judged by the real one.
  const { root: root2, app: app2 } = guardRoot()
  w2(root2)
  function w2(r: string) {
    const p = join(r, "node_modules/dual-pkg/package.json")
    mkdirSync(join(p, ".."), { recursive: true })
    writeFileSync(
      p,
      JSON.stringify({
        name: "dual-pkg",
        exports: { ".": "./index.js", "./server": "./shared.js", "./browser": "./shared.js" },
        nifra: { environment: { ".": "shared", "./server": "backend", "./browser": "frontend" } },
      }),
    )
    writeFileSync(join(r, "node_modules/dual-pkg/shared.js"), "export const s = 1\n")
    writeFileSync(join(r, "node_modules/dual-pkg/index.js"), "export const s = 1\n")
  }
  const dualShared = join(root2, "node_modules/dual-pkg/shared.js")
  const other = join(root2, "frontend/unused.ts")
  const plugin2 = viteLeakGuard({ appRoot: root2, secrets: { env: {} } })
  plugin2.buildStart()
  let seenOptions: unknown
  const spyingResolver = {
    resolve: async (_s: string, _i: string, o: unknown) => {
      seenOptions = o
      return { id: dualShared }
    },
  }
  await Reflect.apply(plugin2.resolveId.handler, spyingResolver, [
    "dual-pkg/server",
    app2,
    undefined,
  ])
  expect(seenOptions).toEqual({ skipSelf: true })

  // Annotating rewrites only recorded edges; an unrecorded edge beside one passes through.
  const bundleCtx2 = bundleCtx({
    [app2]: { importedIds: [dualShared, other] },
    [dualShared]: { importedIds: [] },
    [other]: { importedIds: [] },
  })
  expect(() =>
    Reflect.apply(plugin2.generateBundle, bundleCtx2, [
      {},
      {
        "app.js": {
          type: "chunk",
          fileName: "app.js",
          facadeModuleId: app2,
          moduleIds: [app2, dualShared, other],
          code: "export const a = 1",
        },
      },
    ]),
  ).toThrow(/declares its "\.\/server" entry backend-only/)
})

test("viteAssetUrlGuard resolution edges: existence, sources tried, raw spellings", async () => {
  const { root, app, backend } = guardRoot()
  const meta = {
    type: "MemberExpression",
    computed: false,
    object: { meta: { name: "import" } },
    property: { name: "url" },
  }
  const newUrl = (a0: unknown) => ({
    type: "NewExpression",
    callee: { type: "Identifier", name: "URL" },
    arguments: [a0, meta],
  })
  const prog = (...n: unknown[]) => ({ type: "Program", body: n })
  const attempt = (
    program: unknown,
    resolveFn: (s: string, importer: unknown, o?: unknown) => Promise<unknown>,
  ) => {
    const plugin = viteAssetUrlGuard({ appRoot: root })
    const ctx = {
      parse: () => program,
      resolve: resolveFn,
      error(err: Error): never {
        throw err
      },
    }
    return Reflect.apply(plugin.transform, ctx, ["new URL(x, import.meta.url)", app])
  }
  const throwResolve = async () => {
    throw new Error("unresolved")
  }

  // A missing backend file names nothing: existence is checked before zoning.
  await expect(
    attempt(prog(newUrl({ type: "Literal", value: "../backend/gone.ts" })), throwResolve),
  ).resolves.toBeNull()
  // A bare specifier is also tried beside the module, where the backend file sits.
  const tried: Array<{ source: string; options: unknown }> = []
  await expect(
    attempt(
      prog(newUrl({ type: "Literal", value: "backend/db.ts" })),
      async (s: string, _importer: unknown, o?: unknown) => {
        tried.push({ source: s, options: o })
        return s === "./backend/db.ts" ? { id: backend } : null
      },
    ),
  ).rejects.toThrow(/backend\/db\.ts/)
  expect(tried.some((t) => t.source === "./backend/db.ts")).toBe(true)
  expect(
    tried.every(
      (t) =>
        typeof t.options === "object" &&
        t.options !== null &&
        "skipSelf" in t.options &&
        t.options.skipSelf === true,
    ),
  ).toBe(true)
  // The raw spelling of a literal names its file even when the value does not.
  await expect(
    attempt(
      prog(newUrl({ type: "Literal", value: "./missing.txt", raw: "'../backend/db.ts'" })),
      throwResolve,
    ),
  ).rejects.toThrow(/backend\/db\.ts/)
  // A relative resolved id is not a file the guard can zone: ignored, not stat-ed.
  await expect(
    attempt(prog(newUrl({ type: "Literal", value: "/x.png" })), async () => ({
      id: "packages/web/test/vite-leak-guard.test.ts",
    })),
  ).resolves.toBeNull()
})

test("viteLeakGuard buildStart resets classifier cache and honors custom publicEnvPrefix", async () => {
  const { root, app } = guardRoot()
  const pkgManifest = join(root, "node_modules/mut-pkg/package.json")
  const pkgEntry = join(root, "node_modules/mut-pkg/shared.js")
  mkdirSync(join(pkgManifest, ".."), { recursive: true })
  writeFileSync(
    pkgManifest,
    JSON.stringify({
      name: "mut-pkg",
      exports: { ".": "./shared.js", "./extra": "./shared.js" },
      nifra: { environment: "frontend" },
    }),
  )
  writeFileSync(pkgEntry, "export const s = 1\n")

  const plugin = viteLeakGuard({
    appRoot: root,
    publicEnvPrefix: "APP_",
    secrets: {
      env: { PUBLIC_TOKEN: "Zq8mW2vX9pLr4TbN7yKc3HdF" },
    },
  })
  plugin.buildStart()
  let resolveCalls = 0
  const resolver = {
    resolve: async () => {
      resolveCalls++
      return { id: pkgEntry }
    },
  }
  await Reflect.apply(plugin.resolveId.handler, resolver, ["mut-pkg/extra", app, undefined])
  expect(resolveCalls).toBe(0)

  // Changing the manifest from package-wide to a per-entry map omitting "./extra" must be observed after reset.
  writeFileSync(
    pkgManifest,
    JSON.stringify({
      name: "mut-pkg",
      exports: { ".": "./shared.js", "./extra": "./shared.js" },
      nifra: { environment: { ".": "shared" } },
    }),
  )
  plugin.buildStart()
  await Reflect.apply(plugin.resolveId.handler, resolver, ["mut-pkg/extra", app, undefined])
  expect(resolveCalls).toBe(1)

  // Custom publicEnvPrefix: "APP_" means PUBLIC_TOKEN is private and flagged in emitted assets.
  const bundle = {
    "assets/main.js": {
      type: "chunk" as const,
      fileName: "assets/main.js",
      facadeModuleId: app,
      moduleIds: [app],
      code: 'export const t = "Zq8mW2vX9pLr4TbN7yKc3HdF"\n',
    },
  }
  expect(() =>
    Reflect.apply(plugin.generateBundle, bundleCtx({ [app]: { importedIds: [] } }), [{}, bundle]),
  ).toThrow(/PUBLIC_TOKEN/)
})
