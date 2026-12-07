import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  buildTarget,
  buildTargetWith,
  bunBundler,
  checkHostReach,
  generateServerEntry,
} from "../src/build.ts"
import { type Bundler, renderSizeReport } from "../src/build-plan.ts"
import { buildTargetVite } from "../src/build-vite.ts"
import { discoverRoutes } from "../src/fs.ts"
import type { RenderAdapter } from "../src/index.ts"
import { createWebApp } from "../src/index.ts"
import { streamOf } from "./streams.ts"

// #5 end-to-end: `nifra build --target <t>` packages buildClient + buildServer (+ prerender) into one
// dist/. The CLI is a thin wrapper over `buildTarget`; this exercises the engine directly on a tiny app.
// To keep the engine framework-agnostic (the web package can't depend on web-react), the fixture ships
// a STUB adapter + a STUB client module - same approach as render.test.ts. The temp app lives INSIDE the
// workspace so the generated entry's `@nifrajs/web` import resolves via node_modules hoisting.

const WORKSPACE_TMP_BASE = `${import.meta.dir}/.tmp-build-target-`
let projectRoot: string
let routesDir: string

const stubAdapter: RenderAdapter = {
  renderToStream: (chain, props) =>
    streamOf(`<p>nifra chain=${chain.length}:${JSON.stringify(props.data)}</p>`),
  hydrationHead: () => "<!--hydration-head-->",
}

beforeEach(() => {
  projectRoot = mkdtempSync(WORKSPACE_TMP_BASE)
  routesDir = join(projectRoot, "routes")
  mkdirSync(routesDir, { recursive: true })
  // A minimal home route (no JSX → no framework runtime needed), opted into prerendering.
  writeFileSync(join(routesDir, "index.tsx"), "export default function Home() { return null }\n")
  writeFileSync(join(routesDir, "index.backend.ts"), "export const prerender = true\n")
  // The app's framework wiring - exports a stub adapter the generated server entry imports. It emits a
  // fixed marker ("nifra") so the prerendered HTML is assertable without a real UI framework.
  mkdirSync(join(projectRoot, "backend"), { recursive: true })
  writeFileSync(
    join(projectRoot, "backend/framework.ts"),
    "import { streamOf } from './stub-adapter.ts'\n" +
      "export const adapter = {\n" +
      '  renderToStream: () => streamOf("<p>nifra</p>"),\n' +
      "  hydrationHead: () => '<!--hydration-head-->',\n" +
      "}\n",
  )
  writeFileSync(
    join(projectRoot, "backend/stub-adapter.ts"),
    "export const streamOf = (s) => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(s)); c.close() } })\n",
  )
  // The stub client runtime the client bundle imports (exports `mountRouter`).
  mkdirSync(join(projectRoot, "frontend"), { recursive: true })
  writeFileSync(join(projectRoot, "frontend/client-stub.ts"), "export function mountRouter() {}\n")
})
afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true })
})

test.each([buildTarget, buildTargetVite])(
  "%p reports hydration JS only when a route's backend setting is known to enable it",
  async (build) => {
    const front = "export default function Page() { return null }\n"
    const settings = {
      "server-only": "export const hydrate: boolean = false as const\n",
      computed: "export const hydrate = false || Boolean(globalThis.location)\n",
      dependent: "export const hydrate = Boolean(globalThis.location)\n",
      forwarded: "export * from '../shared/hydration.ts'\n",
      alias: "const enabled = false; export { enabled as hydrate }\n",
    }
    for (const [name, source] of Object.entries(settings)) {
      writeFileSync(join(routesDir, `${name}.tsx`), front)
      writeFileSync(join(routesDir, `${name}.backend.ts`), source)
    }
    writeFileSync(join(routesDir, "server-only.tsx"), `import "./server-only.css"\n${front}`)
    writeFileSync(join(routesDir, "server-only.css"), "body { margin: 0 }")
    mkdirSync(join(projectRoot, "shared"))
    writeFileSync(join(projectRoot, "shared/hydration.ts"), "export const hydrate = false\n")
    writeFileSync(
      join(projectRoot, "shared/label.ts"),
      "export const label = (name: string) => name.toUpperCase()\n",
    )
    for (const name of ["index", "plain"]) {
      writeFileSync(
        join(routesDir, `${name}.tsx`),
        `import { label } from "../shared/label.ts"\nexport default function Page() { return label(${JSON.stringify(name)}) }\n`,
      )
    }

    const result = await build("bun", {
      routesDir,
      outDir: join(projectRoot, "dist"),
      workDir: join(projectRoot, ".work"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      reportRouteAssets: true,
    })
    const route = (pattern: string) => result.size.routes?.find((row) => row.pattern === pattern)
    expect(route("/server-only")).toMatchObject({ javascript: [], javascriptGzip: 0 })
    expect(route("/server-only")?.stylesheetsGzip).toBeGreaterThan(0)
    for (const pattern of ["/computed", "/dependent", "/forwarded", "/alias"]) {
      expect(route(pattern)).toMatchObject({ javascript: [], javascriptGzip: null })
    }
    const homeJs = route("/")?.javascript ?? []
    const plainJs = route("/plain")?.javascript ?? []
    expect(homeJs).toContain(result.client.entry)
    expect(plainJs).toContain(result.client.entry)
    expect(plainJs.some((url) => url !== result.client.entry && homeJs.includes(url))).toBe(true)
    expect(renderSizeReport(result.size)).toContain("/computed  JS unknown (hydrate export)")
  },
)

test("--target cloudflare → _worker.js + _routes.json + /assets bundle", async () => {
  const outDir = join(projectRoot, "dist")
  mkdirSync(join(projectRoot, "public", ".well-known", "acme-challenge"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "robots.txt"), "User-agent: *")
  writeFileSync(join(projectRoot, "public", ".well-known", "acme-challenge", "token"), "challenge")
  const result = await buildTarget("cloudflare", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  })

  expect(result.target).toBe("cloudflare")
  // The three artifacts the Cloudflare Pages deploy needs.
  expect(existsSync(join(outDir, "_worker.js"))).toBe(true)
  expect(existsSync(join(outDir, "_routes.json"))).toBe(true)
  expect(existsSync(join(outDir, "assets"))).toBe(true)
  expect(readFileSync(join(outDir, "robots.txt"), "utf8")).toBe("User-agent: *")
  expect(readFileSync(join(outDir, ".well-known", "acme-challenge", "token"), "utf8")).toBe(
    "challenge",
  )
  expect(existsSync(join(outDir, "assets", "robots.txt"))).toBe(false)
  // The client entry from the manifest lands under /assets/*.
  expect(result.client.entry).toMatch(/^\/assets\/.*\.js$/)
  const entryFile = join(outDir, "assets", result.client.entry.slice("/assets/".length))
  expect(existsSync(entryFile)).toBe(true)

  // _routes.json excludes the static asset bundle from the worker.
  const routes = JSON.parse(readFileSync(join(outDir, "_routes.json"), "utf8")) as {
    exclude: string[]
  }
  expect(routes.exclude).toContain("/assets/*")
  expect(routes.exclude).toContain("/robots.txt")
  expect(routes.exclude).toContain("/.well-known/acme-challenge/token")

  // The scratch work dir is cleaned up.
  expect(existsSync(join(projectRoot, ".work"))).toBe(false)

  // A size report was computed over the client + worker outputs.
  expect(result.size.chunks.length).toBeGreaterThan(0)
  expect(result.size.totalGzip).toBeGreaterThan(0)
}, 60_000)

test("--target vercel → Build Output API v3 (config.json, static/, functions/index.func)", async () => {
  const outDir = join(projectRoot, ".vercel/output")
  mkdirSync(join(projectRoot, "public"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "robots.txt"), "User-agent: *")
  const result = await buildTarget("vercel", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-vercel"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  })
  expect(JSON.parse(readFileSync(join(outDir, "config.json"), "utf8"))).toEqual({
    version: 3,
    routes: [{ handle: "filesystem" }, { src: "/(.*)", dest: "/index" }],
  })
  const fn = join(outDir, "functions/index.func")
  expect(JSON.parse(readFileSync(join(fn, ".vc-config.json"), "utf8"))).toEqual({
    runtime: "edge",
    entrypoint: "index.js",
  })
  expect(readFileSync(join(fn, "index.js"), "utf8")).toContain("export")
  // Static files sit where the filesystem route serves them: the hashed bundle and public/.
  expect(existsSync(join(outDir, "static", result.client.entry.replace(/^\//, "")))).toBe(true)
  expect(readFileSync(join(outDir, "static/robots.txt"), "utf8")).toBe("User-agent: *")
  expect(existsSync(join(outDir, "assets"))).toBe(false)
  expect(result.run).toContain("vercel deploy --prebuilt")
}, 60_000)

test("--target static → prerenders opted-in routes to index.html", async () => {
  const outDir = join(projectRoot, "dist-static")
  const manifest = discoverRoutes(routesDir)
  // prerenderApp is a FACTORY given the client build's manifest, so the hydration <script> uses the REAL
  // content-hashed entry that was emitted (not a placeholder that would 404 → no hydration).
  const app = (client: { entry: string }) =>
    createWebApp({ adapter: stubAdapter, manifest, clientEntry: client.entry })

  const result = await buildTarget("static", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-static"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    prerenderApp: app,
  })

  expect(result.target).toBe("static")
  expect(existsSync(join(outDir, "index.html"))).toBe(true)
  const html = readFileSync(join(outDir, "index.html"), "utf8")
  expect(html).toContain("nifra")
  // The client bundle is still emitted under /assets for hydration.
  expect(existsSync(join(outDir, "assets"))).toBe(true)
  // Regression guard (static hydration): the emitted HTML must reference the REAL content-hashed client
  // entry, and that file must actually exist under /assets - a placeholder 404s → the page never hydrates.
  expect(result.client.entry).toMatch(/\/_nifra-entry-[A-Za-z0-9]+\.js$/)
  expect(html).toContain(`"${result.client.entry}"`)
  expect(existsSync(join(outDir, result.client.entry.replace(/^\//, "")))).toBe(true)
  // The generated client-entry SOURCE must NOT ship: only the hashed .js belongs in the deploy dir.
  expect(existsSync(join(outDir, "assets", "_nifra-entry.ts"))).toBe(false)
}, 60_000)

test("--target bun persists the CSS loading policy in the client manifest", async () => {
  const outDir = join(projectRoot, "dist-bun-css")
  const result = await buildTarget("bun", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-bun-css"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    cssLoading: "deferred",
  })

  expect(result.client.cssLoading).toBe("deferred")
  const diskManifest = JSON.parse(
    readFileSync(join(outDir, "assets", "manifest.json"), "utf8"),
  ) as { cssLoading?: string }
  expect(diskManifest.cssLoading).toBe("deferred")
}, 60_000)

test("--target static with no prerenderable route throws a clear error", async () => {
  // Replace the opted-in route with one that doesn't opt in.
  writeFileSync(join(routesDir, "index.tsx"), "export default function Home() { return null }\n")
  rmSync(join(routesDir, "index.backend.ts"))
  const manifest = discoverRoutes(routesDir)
  const app = (client: { entry: string }) =>
    createWebApp({ adapter: stubAdapter, manifest, clientEntry: client.entry })
  const promise = buildTarget("static", {
    routesDir,
    outDir: join(projectRoot, "dist-empty"),
    workDir: join(projectRoot, ".work-empty"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    prerenderApp: app,
  })
  await expect(promise).rejects.toThrow(/no routes were prerendered/)
}, 60_000)

test("--target static prerenders the pages the build names, not only the routes that opt in", async () => {
  writeFileSync(join(routesDir, "index.tsx"), "export default function Home() { return null }\n")
  rmSync(join(routesDir, "index.backend.ts"))
  const manifest = discoverRoutes(routesDir)
  const app = (client: { entry: string }) =>
    createWebApp({ adapter: stubAdapter, manifest, clientEntry: client.entry })
  const outDir = join(projectRoot, "dist-named")
  await buildTarget("static", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-named"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    prerenderApp: app,
    prerenderPaths: ["/"],
  })
  expect(existsSync(join(outDir, "index.html"))).toBe(true)
}, 60_000)

test("prerenderPaths is for the static target: a server target refuses it before building", async () => {
  const promise = buildTarget("bun", {
    routesDir,
    outDir: join(projectRoot, "dist-bun-named"),
    workDir: join(projectRoot, ".work-bun-named"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    prerenderPaths: ["/"],
  })
  await expect(promise).rejects.toThrow(/prerenderPaths applies to the static target only, not bun/)
  expect(existsSync(join(projectRoot, "dist-bun-named"))).toBe(false)
}, 60_000)

test("a public file that shares the server bundle's path is refused, not served as the bundle", async () => {
  mkdirSync(join(projectRoot, "public"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "Server.js"), "console.log('a public script')\n")
  const promise = buildTarget("bun", {
    routesDir,
    outDir: join(projectRoot, "dist-public-clash"),
    workDir: join(projectRoot, ".work-public-clash"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  })
  await expect(promise).rejects.toThrow(
    /public file\(s\) \/Server\.js would be overwritten by the bun/,
  )
}, 60_000)

test("cloudflare refuses a public _routes.json, which the build writes itself", async () => {
  mkdirSync(join(projectRoot, "public"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "_routes.json"), "{}")
  const promise = buildTarget("cloudflare", {
    routesDir,
    outDir: join(projectRoot, "dist-cf-clash"),
    workDir: join(projectRoot, ".work-cf-clash"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  })
  await expect(promise).rejects.toThrow(/\/_routes\.json would be overwritten by the cloudflare/)
}, 60_000)

// A deploy ships the server entry alone, so a split server build would fail at its first lazy import.
test("a server build that emits code chunks is refused on every server target", async () => {
  const splitting = { lazy: true }
  const bundler: Bundler = {
    ...bunBundler,
    buildServer: (input) => bunBundler.buildServer({ ...input, ...splitting }),
  }
  for (const target of ["bun", "node", "deno", "cloudflare", "vercel"] as const) {
    const promise = buildTargetWith(
      target,
      {
        routesDir,
        outDir: join(projectRoot, `dist-split-${target}`),
        workDir: join(projectRoot, `.work-split-${target}`),
        clientModule: join(projectRoot, "frontend/client-stub.ts"),
        adapterImport: join(projectRoot, "backend/framework.ts"),
      },
      bundler,
    )
    await expect(promise).rejects.toThrow(
      new RegExp(`\\(chunk-[\\w-]+\\.js.*\\), but the ${target} deploy ships the entry alone`),
    )
  }
}, 300_000)

// The built Bun server's URL, read from its startup line rather than polled.
async function listening(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder()
  let seen = ""
  for await (const chunk of stdout) {
    seen += decoder.decode(chunk, { stream: true })
    const port = /localhost:(\d+)/.exec(seen)?.[1]
    if (port !== undefined) return `http://127.0.0.1:${port}`
  }
  throw new Error(`the built server exited before listening:\n${seen}`)
}

test.each([buildTarget, buildTargetVite])(
  "%p preloads all eager modules for the matched route",
  async (build) => {
    writeFileSync(
      join(routesDir, "other.tsx"),
      "export default function Other() { return 'other' }",
    )
    const outDir = join(projectRoot, "dist-preload")
    const result = await build("bun", {
      routesDir,
      outDir,
      workDir: join(projectRoot, ".work-preload"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      reportRouteAssets: true,
    })
    const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
      env: { ...process.env, PORT: "0" },
      stdout: "pipe",
      stderr: "ignore",
    })
    try {
      const base = await listening(proc.stdout)
      const res = await fetch(base)
      const html = await res.text()
      const urls = [...html.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map(
        (match) => match[1],
      )
      const expected = result.size.routes?.find((row) => row.pattern === "/")?.javascript ?? []
      expect(res.status).toBe(200)
      expect(expected.length).toBeGreaterThan(1)
      expect(urls.toSorted()).toEqual([...expected].sort())
    } finally {
      proc.kill()
      await proc.exited
    }
  },
  60_000,
)

test("--target bun caches only the build's content-hashed files as immutable", async () => {
  mkdirSync(join(projectRoot, "public", "assets"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "assets", "logo.png"), "png")
  writeFileSync(join(projectRoot, "public", "robots.txt"), "User-agent: *\n")
  const outDir = join(projectRoot, "dist-bun-hashed")
  const result = await buildTarget("bun", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-bun-hashed"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  })
  const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
    stderr: "ignore",
  })
  try {
    const base = await listening(proc.stdout)
    const cacheOf = async (path: string) => {
      const res = await fetch(`${base}${path}`)
      expect(res.status).toBe(200)
      await res.arrayBuffer()
      return res.headers.get("cache-control")
    }
    expect(await cacheOf(result.client.entry)).toBe("public, max-age=31536000, immutable")
    // A public file copied under /assets/ keeps its name across deploys, so it must revalidate.
    expect(await cacheOf("/assets/logo.png")).toBe("public, max-age=86400")
    expect(await cacheOf("/assets/manifest.json")).toBe("public, max-age=86400")
    expect(await cacheOf("/robots.txt")).toBe("public, max-age=86400")
  } finally {
    proc.kill()
    await proc.exited
  }
}, 60_000)

test("--target bun serves a public file over a page that matches its path, from Bun's own table", async () => {
  // A root `[slug]` page is one Bun serves from its route table, without the fetch fallback.
  writeFileSync(join(routesDir, "[slug].tsx"), "export default function Slug() { return null }\n")
  mkdirSync(join(projectRoot, "public"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "robots.txt"), "User-agent: *\n")
  const outDir = join(projectRoot, "dist-bun-shadow")
  await buildTarget("bun", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-bun-shadow"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  })
  const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
    stderr: "ignore",
  })
  try {
    const base = await listening(proc.stdout)
    const robots = await fetch(`${base}/robots.txt`)
    expect(robots.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(await robots.text()).toBe("User-agent: *\n")
    const page = await fetch(`${base}/hello`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain("<p>nifra</p>")
  } finally {
    proc.kill()
    await proc.exited
  }
}, 60_000)

// Windows has no SIGTERM: Bun terminates the process outright, so the handlers never run.
test.skipIf(process.platform === "win32")(
  "--target bun with selfHost.gracefulSignals stops on SIGTERM and exits on its own",
  async () => {
    const outDir = join(projectRoot, "dist-bun-signals")
    await buildTarget("bun", {
      routesDir,
      outDir,
      workDir: join(projectRoot, ".work-bun-signals"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      selfHost: { gracefulSignals: { drainMs: 1000 }, idleTimeoutSec: 30 },
    })
    const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
      env: { ...process.env, PORT: "0" },
      stdout: "pipe",
      stderr: "ignore",
    })
    try {
      const base = await listening(proc.stdout)
      expect((await fetch(`${base}/robots.txt`)).status).toBe(404)
      proc.kill("SIGTERM")
      // Without the handlers SIGTERM kills the process; with them stop() drains and nothing holds it.
      expect(await proc.exited).toBe(0)
      expect(proc.signalCode).toBeNull()
    } finally {
      proc.kill()
      await proc.exited
    }
  },
  60_000,
)

test("buildTarget refuses a selfHost setting of the wrong shape before it builds", async () => {
  const outDir = join(projectRoot, "dist-bun-bad-selfhost")
  await expect(
    buildTarget("bun", {
      routesDir,
      outDir,
      workDir: join(projectRoot, ".work-bun-bad-selfhost"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      selfHost: { idleTimeoutSec: 300 },
    }),
  ).rejects.toThrow("[nifra/web] buildTarget: selfHost idleTimeoutSec must be a whole number")
  expect(existsSync(outDir)).toBe(false)
})

const DENO = Bun.which("deno")

test.skipIf(DENO === null)(
  "--target deno serves through @nifrajs/deno: a public file over a page at its path, pages from the app",
  async () => {
    writeFileSync(join(routesDir, "[slug].tsx"), "export default function Slug() { return null }\n")
    mkdirSync(join(projectRoot, "public"), { recursive: true })
    writeFileSync(join(projectRoot, "public", "robots.txt"), "User-agent: *\n")
    const outDir = join(projectRoot, "dist-deno")
    await buildTarget("deno", {
      routesDir,
      outDir,
      workDir: join(projectRoot, ".work-deno"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      selfHost: { gracefulSignals: true },
    })
    const proc = Bun.spawn(
      [
        DENO ?? "deno",
        "run",
        "--quiet",
        "--no-config",
        "--no-lock",
        "-A",
        join(outDir, "server.js"),
      ],
      {
        env: { ...process.env, PORT: "0", DENO_NO_UPDATE_CHECK: "1", NO_COLOR: "1" },
        stdout: "pipe",
        stderr: "ignore",
      },
    )
    try {
      const base = await listening(proc.stdout)
      const robots = await fetch(`${base}/robots.txt`)
      expect(robots.headers.get("content-type")).toBe("text/plain; charset=utf-8")
      expect(await robots.text()).toBe("User-agent: *\n")
      const page = await fetch(`${base}/hello`)
      expect(page.status).toBe(200)
      expect(await page.text()).toContain("<p>nifra</p>")
      proc.kill("SIGTERM")
      expect(await proc.exited).toBe(0)
    } finally {
      proc.kill()
      await proc.exited
    }
  },
  60_000,
)

// The partner-domain shape: every host but the app's own renders only the public surface.
const HOST_POLICY_MODULE =
  'import { createHostPolicy } from "@nifrajs/web"\n' +
  "const own = new Set(['app.test', 'localhost', '127.0.0.1'])\n" +
  "export const hostPolicy = createHostPolicy({ rules: [{ hosts: (host) => !own.has(host), pages: ['/', '/p/:id'] }] })\n"

function hostPolicyApp(): void {
  writeFileSync(
    join(routesDir, "index.tsx"),
    'import "./index.css"\nexport default function Home() { return null }\n',
  )
  writeFileSync(join(routesDir, "index.css"), "p { color: teal }\n")
  mkdirSync(join(routesDir, "p"), { recursive: true })
  writeFileSync(join(routesDir, "p/[id].tsx"), "export default function Item() { return null }\n")
  writeFileSync(join(routesDir, "login.tsx"), "export default function Login() { return null }\n")
  mkdirSync(join(projectRoot, "public"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "sw.js"), "self.addEventListener('fetch', () => {})\n")
  writeFileSync(join(projectRoot, "backend/policy.ts"), HOST_POLICY_MODULE)
}

test("--target bun with a host policy: a restricted host loads every file its pages reference, and no other page", async () => {
  hostPolicyApp()
  const outDir = join(projectRoot, "dist-bun-host-policy")
  const result = await buildTarget("bun", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-bun-host-policy"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    optionImports: { hostPolicy: join(projectRoot, "backend/policy.ts") },
  })
  // The page must reference both halves of the bundle, or the check below proves nothing.
  expect(result.client.css?.length).toBeGreaterThan(0)
  const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
    stderr: "ignore",
  })
  try {
    const base = await listening(proc.stdout)
    const send = (path: string, host: string) => fetch(`${base}${path}`, { headers: { host } })
    const report = await checkHostReach({
      fetch: send,
      host: "partner.example",
      pages: ["/", "/p/7"],
      refused: ["/login", "/assets/missing.js", "/server.js"],
    })
    expect(report.failures).toEqual([])
    const fetched = report.results.filter((r) => r.kind === "asset").map((r) => r.path)
    expect(fetched).toContain(result.client.entry)
    for (const css of result.client.css ?? []) expect(fetched).toContain(css)
    // The build's own public file is one of its files, so the restricted host gets it too.
    expect((await send("/sw.js", "partner.example")).status).toBe(200)
    // The app's own host is not restricted.
    expect((await send("/login", "app.test")).status).toBe(200)
  } finally {
    proc.kill()
    await proc.exited
  }
}, 60_000)

test("--target cloudflare with a host policy sends every file request through the worker", async () => {
  hostPolicyApp()
  const outDir = join(projectRoot, "dist-cf-host-policy")
  await buildTarget("cloudflare", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-cf-host-policy"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    optionImports: { hostPolicy: join(projectRoot, "backend/policy.ts") },
  })
  // An excluded path is answered from the CDN before the worker, where no policy runs.
  const routes: unknown = JSON.parse(readFileSync(join(outDir, "_routes.json"), "utf8"))
  expect(routes).toEqual({ version: 1, include: ["/*"], exclude: [] })
}, 60_000)

test("the generated entries put a host policy ahead of their static files", () => {
  const optionImports = { hostPolicy: "../backend/policy.ts" }
  const entry = (target: "bun" | "node" | "deno" | "cloudflare") =>
    generateServerEntry({ target, adapterImport: "../framework.ts", optionImports })
  for (const target of ["bun", "node", "deno", "cloudflare"] as const) {
    const code = entry(target)
    expect(code).toContain("import { buildAssets, clientEntry,")
    expect(code).toContain("  hostPolicy,\n  buildAssets,\n")
  }
  expect(entry("cloudflare")).toContain(
    'hostPolicy.allows(request.headers.get("host") ?? "", pathname, buildAssets)',
  )
  // Each self-hosted entry hands the policy to both of its mounts.
  for (const target of ["bun", "node", "deno"] as const) {
    expect(
      entry(target).match(/allow: \(host: string, pathname: string\) => hostPolicy\.allows/g)
        ?.length,
    ).toBe(2)
  }
  // Without a policy, nothing changes.
  const plain = generateServerEntry({ target: "bun", adapterImport: "../framework.ts" })
  expect(plain).not.toContain("hostPolicy")
  expect(plain).not.toContain("buildAssets")
})

const prerenderingApp = (client: { entry: string }) =>
  createWebApp({
    adapter: stubAdapter,
    manifest: discoverRoutes(routesDir),
    clientEntry: client.entry,
  })

test("--target bun answers a prerendered page from its file and renders the rest on demand", async () => {
  const outDir = join(projectRoot, "dist-bun-prerendered")
  await buildTarget("bun", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-bun-prerendered"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    prerenderApp: prerenderingApp,
  })
  const file = join(outDir, "_prerendered", "index.html")
  // Marked after the build, so a response carrying the mark came from the file and not a render.
  writeFileSync(file, readFileSync(file, "utf8").replace("<p>nifra", "<p>from-file nifra"))
  const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
    stderr: "ignore",
  })
  try {
    const base = await listening(proc.stdout)
    const page = await fetch(`${base}/`)
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(await page.text()).toContain("<p>from-file nifra")
    const onDemand = await (await fetch(`${base}/?tab=1`)).text()
    expect(onDemand).toContain("<p>nifra</p>")
    expect(onDemand).not.toContain("from-file")
    // The page files are not public files.
    expect((await fetch(`${base}/_prerendered/index.html`)).status).toBe(404)
  } finally {
    proc.kill()
    await proc.exited
  }
}, 60_000)

test("a route that cannot load at build time costs the bun build its prerender, not the build", async () => {
  writeFileSync(join(routesDir, "broken.tsx"), 'throw new Error("needs a production database")\n')
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  try {
    const outDir = join(projectRoot, "dist-bun-broken")
    await buildTarget("bun", {
      routesDir,
      outDir,
      workDir: join(projectRoot, ".work-bun-broken"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      prerenderApp: prerenderingApp,
    })
    expect(existsSync(join(outDir, "_prerendered"))).toBe(false)
    expect(readFileSync(join(outDir, "server.js"), "utf8")).not.toContain("_prerendered")
    expect(String(warn.mock.calls[0]?.[0])).toContain("needs a production database")
  } finally {
    warn.mockRestore()
  }
}, 60_000)

test("a secret in a page a bun build prerenders still fails the build", async () => {
  const name = "NIFRA_BUILD_TARGET_TEST_TOKEN"
  const value = "Zq8mW2vX9pLr4TbN7yKc3HdF"
  process.env[name] = value
  try {
    const failure = await buildTarget("bun", {
      routesDir,
      outDir: join(projectRoot, "dist-bun-secret"),
      workDir: join(projectRoot, ".work-bun-secret"),
      clientModule: join(projectRoot, "frontend/client-stub.ts"),
      adapterImport: join(projectRoot, "backend/framework.ts"),
      prerenderApp: () => ({
        fetch: () => new Response(`<p>${value}</p>`, { headers: { "content-type": "text/html" } }),
      }),
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(String(failure)).toContain(`value of ${name}`)
  } finally {
    delete process.env[name]
  }
}, 60_000)

test("a public file under _prerendered/ is refused by a prerendering bun build", async () => {
  mkdirSync(join(projectRoot, "public", "_prerendered"), { recursive: true })
  writeFileSync(join(projectRoot, "public", "_prerendered", "index.html"), "<p>public</p>")
  const failure = await buildTarget("bun", {
    routesDir,
    outDir: join(projectRoot, "dist-bun-clash"),
    workDir: join(projectRoot, ".work-bun-clash"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    prerenderApp: prerenderingApp,
  }).then(
    () => undefined,
    (error: unknown) => error,
  )
  expect(String(failure)).toContain("/_prerendered/index.html sit under /_prerendered/")
}, 60_000)

test("the node entry reads prerendered pages; the edge and deno entries refuse them", () => {
  const prerenderedPages = {
    "/": { file: "index.html", headers: { "content-language": "en" } },
  }
  const node = generateServerEntry({
    target: "node",
    adapterImport: "./framework.ts",
    prerenderedPages,
  })
  expect(node).toContain('import { createWebApp, prerenderedPageReader } from "@nifrajs/web"')
  expect(node).toContain('pages: {"/":{"content-language":"en"}},')
  expect(node).toContain('files: {"/":"index.html"},')
  expect(node).toContain("  prerenderedPages,")
  expect(generateServerEntry({ target: "node", adapterImport: "./framework.ts" })).not.toContain(
    "prerendered",
  )
  for (const target of ["deno", "cloudflare", "vercel"] as const) {
    expect(() =>
      generateServerEntry({ target, adapterImport: "./framework.ts", prerenderedPages }),
    ).toThrow(`served by the bun and node targets, not ${target}`)
  }
})

test("--target bun with a live runtime: the server answers its load endpoint and the client entry reaches it", async () => {
  writeFileSync(
    join(projectRoot, "backend/live.ts"),
    'import { live as createLive } from "@nifrajs/web/live"\n' +
      'export const live = createLive({ secret: "build-target-live-secret-0123456789", subject: () => null, loadPath: "/rt/load" })\n',
  )
  const outDir = join(projectRoot, "dist-bun-live")
  const result = await buildTarget("bun", {
    routesDir,
    outDir,
    workDir: join(projectRoot, ".work-bun-live"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
    optionImports: { live: join(projectRoot, "backend/live.ts") },
    live: { loadPath: "/rt/load" },
  })
  const entry = readFileSync(join(outDir, result.client.entry), "utf8")
  expect(entry).toContain("/rt/load")
  const proc = Bun.spawn([process.execPath, join(outDir, "server.js")], {
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
    stderr: "ignore",
  })
  try {
    const base = await listening(proc.stdout)
    // The runtime's own refusal, not a 404: the endpoint is served.
    const res = await fetch(`${base}/rt/load`, { method: "POST", body: "{}" })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: "forbidden_origin" })
  } finally {
    proc.kill()
    await proc.exited
  }
}, 60_000)

test("a build with a live runtime and no live client entry, or the reverse, is refused", async () => {
  const base = {
    routesDir,
    workDir: join(projectRoot, ".work-half-live"),
    clientModule: join(projectRoot, "frontend/client-stub.ts"),
    adapterImport: join(projectRoot, "backend/framework.ts"),
  }
  await expect(
    buildTarget("bun", {
      ...base,
      outDir: join(projectRoot, "dist-half-1"),
      optionImports: { live: join(projectRoot, "backend/live.ts") },
    }),
  ).rejects.toThrow("go together")
  await expect(
    buildTarget("bun", { ...base, outDir: join(projectRoot, "dist-half-2"), live: {} }),
  ).rejects.toThrow("go together")
})

test("a generated entry hands the app's live runtime to createWebApp", () => {
  const code = generateServerEntry({
    target: "bun",
    adapterImport: "../framework.ts",
    optionImports: { live: "../backend/live.ts" },
  })
  expect(code).toContain('import { live } from "../backend/live.ts"')
  expect(code).toContain("  live,\n")
})
