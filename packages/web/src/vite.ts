/**
 * `@nifrajs/web/vite` - a **dev-only** server with true HMR, backed by Vite in middleware mode. nifra's
 * production pipeline stays Bun-native (`@nifrajs/web/build` → `Bun.build`); this is purely for the dev
 * loop. Bun's own HMR is dev-server-only and DCE's `import.meta.hot` under `Bun.build` (nifra's bundler),
 * so HMR comes from Vite + the framework's official Vite plugin (React Fast Refresh, Vue/Svelte/Solid
 * HMR) - which you inject via `plugins` (the same structural-injection idiom as the Bun/codec plugins).
 *
 * Flow: Vite serves + HMR-swaps the client modules (nifra's codegen'd entry + the route files); nifra
 * still **SSRs** each request, and the rendered HTML is run through `vite.transformIndexHtml` so Vite
 * injects its HMR client + the framework's refresh preamble. Node `http` (not `Bun.serve`) because
 * Vite's `middlewares` are Connect-style - it runs fine under Bun.
 */

import { type Dirent, existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path"
import { singleCopyPackageNames } from "@nifrajs/core/single-copy"
import { isHiddenPath } from "@nifrajs/core/static-file"
import { CLIENT_BATCH_MAX_BYTES } from "./dev-client.ts"
import { DEV_REQUEST_ID_HEADER, DEV_SERVER_FILES } from "./dev-feed.ts"
import { listenOrExplain } from "./dev-port.ts"
import {
  createDevSession,
  type DevAppHooks,
  isDevAgentPath,
  isLoopbackHost,
} from "./dev-session.ts"
import { discoverRoutes } from "./fs.ts"
import {
  DEFAULT_DEV_PORT,
  generateClientEntry,
  type LiveClientEntry,
  setSsrModuleLoader,
} from "./index.ts"
import { admitViteTags } from "./internal/dev-csp.ts"
import { type UpgradableApp, upgradeOnNode } from "./internal/dev-websocket.ts"
import { viteDedupePackages } from "./internal/identity-policy.ts"
import {
  assertIdentityParity,
  collectIdentityParity,
  formatIdentityParityFindings,
  identityParityHeadline,
} from "./internal/parity.ts"
import { vitePublicEnvPrefix } from "./internal/server-boundary.ts"
import { importVite } from "./internal/vite-import.ts"
import { normalizeRolldownPlugins } from "./internal/vite-plugin-compat.ts"
import { scopedName } from "./plugins/css-modules.ts"
import {
  DEV_ROOT_ENV,
  DEV_ROUTES_ENV,
  normalizeFilePath,
  portablePath,
  reproduciblePath,
} from "./plugins/kit.ts"
import { viteServerFnStub } from "./plugins/vite-server-fn.ts"
import { viteZoneGuard } from "./plugins/vite-zone-guard.ts"

/** Minimal app surface - `createWebApp(...)` satisfies it. */
interface FetchApp extends UpgradableApp {
  fetch(request: Request): Response | Promise<Response>
}

// A node in Vite's module graph. `importers` is the union of client and SSR importers - walking it
// over-invalidates (a client-only importer gets re-evaluated on the SSR side too), which is safe:
// re-evaluation is idempotent, and correctness of the served module beats sparing a dev re-eval.
interface ViteModuleNode {
  readonly importers: Set<ViteModuleNode>
}
// Structural slice of Vite's legacy unified module graph. Absent on a Vite that renamed it (the
// invalidation degrades to Vite's own change handling, i.e. today's behavior) - never a hard failure.
interface ViteModuleGraph {
  getModulesByFile(file: string): Set<ViteModuleNode> | undefined
  invalidateModule(mod: ViteModuleNode): void
}
// Structural slice of the Vite dev server this module drives (avoids a hard type dep on `vite`).
interface ViteLike {
  /** Load a module through VITE's graph - the seam that makes the Vite pipeline own SSR too. */
  ssrLoadModule(url: string): Promise<Record<string, unknown>>
  readonly middlewares: (
    req: IncomingMessage,
    res: ServerResponse,
    next: (error?: unknown) => void,
  ) => void
  transformIndexHtml(url: string, html: string): Promise<string>
  ssrFixStacktrace(err: Error): void
  /** The module graph, used to invalidate a changed file AND its transitive importers before reload. */
  readonly moduleGraph?: ViteModuleGraph
  /** The resolved config: `publicDir` is absolute, or `""` when the public directory is off. */
  readonly config?: {
    readonly publicDir?: string
    readonly server?: { readonly allowedHosts?: true | readonly string[] }
  }
  readonly watcher: {
    on(event: "change" | "add" | "unlink", cb: (path: string) => void): void
    on(event: "ready", cb: () => void): void
    /** Chokidar's ready state, used to handle a ready event emitted before this adapter attaches. */
    readonly _readyEmitted?: boolean
  }
  close(): Promise<void>
}
interface ViteModule {
  createServer(config: Record<string, unknown>): Promise<ViteLike>
  // Present only on rolldown-vite (Vite 8+); used to gate the optimizeDeps.jsx-key normalization below.
  readonly rolldownVersion?: string
}

// `node:http` server type the request handler runs on (also the HMR WebSocket host - see below).
type NodeHttpServer = ReturnType<typeof createHttpServer>

export interface ViteDevServerOptions {
  /** Absolute (or cwd-relative) path to the `routes/` dir. */
  readonly routesDir: string
  /** Client runtime module providing `mountRouter` (e.g. `"@nifrajs/web-react/client"`). */
  readonly clientModule: string
  /**
   * Build the nifra app for the given dev client-entry URL.
   *
   * `load` resolves a route module through **Vite's** graph (`ssrLoadModule`). Pass it to
   * `discoverRoutes(routesDir, { load })` so SSR and the client are resolved by the SAME toolchain.
   * Without it SSR resolves through Bun while the client resolves through Vite - two resolvers, one
   * process - which is what makes `resolve.dedupe` fail to reach SSR and produces the dual-React
   * crash. Vite re-evaluates on change, so no `importQuery` cache-buster is needed alongside it.
   *
   * Pass `dev.onLoaderError` to `createWebApp` so failures an `_error` boundary renders still reach the
   * dev feed (`nifra errors`).
   */
  readonly createApp: (
    clientEntry: string,
    load: (absolutePath: string) => Promise<unknown>,
    dev: DevAppHooks,
  ) => FetchApp | Promise<FetchApp>
  /** Vite plugins - inject your framework's official plugin, e.g. `[react()]`. */
  readonly plugins?: readonly unknown[]
  /**
   * Extra `resolve.conditions` prepended ahead of nifra's defaults - some frameworks need their own
   * (e.g. Solid's `"solid"` condition routes `solid-js` to its source/JSX-dev build).
   */
  readonly conditions?: readonly string[]
  /**
   * Compile-time `define` replacements (e.g. Vue's `__VUE_OPTIONS_API__` flags). Vite already sets
   * `process.env.NODE_ENV` in dev; this is for framework feature flags the plugin doesn't inject.
   */
  readonly define?: Readonly<Record<string, string>>
  /** Vite project root (default `process.cwd()`). */
  readonly root?: string
  /** Port (default {@link DEFAULT_DEV_PORT}). */
  readonly port?: number
  /**
   * Use polling for the file watcher. Native fs events (fsevents/inotify) are unreliable inside
   * containers, networked filesystems, and some sandboxes - there, HMR silently never fires. Set
   * `true` (or the env var `CHOKIDAR_USEPOLLING=1`) to poll instead. Default: off (native events).
   */
  readonly poll?: boolean
  /** Vite public directory. Defaults to `<root>/public`; `false` disables it. */
  readonly publicDir?: string | false
  /** Client-visible environment prefix (default `"PUBLIC_"`; empty disables exposure). */
  readonly publicEnvPrefix?: string
  /**
   * Downgrade the startup identity-parity check from a hard failure to a loud warning (dev only).
   * The check catches two physical copies of an identity-sensitive package (e.g. React) resolving in
   * one process, which reliably breaks hydration and framework context. When a duplicate comes from a
   * linked sibling repo you cannot fix in the moment, set this to keep the dev server running while you
   * resolve it; `nifra build` never honors it. Wired to `nifra dev --allow-duplicate-identity`.
   */
  readonly allowDuplicateIdentity?: boolean
  /**
   * Write `.nifra/dev-server.json` (how `nifra errors`/`nifra logs` and the MCP tools find this server)
   * and the persisted dev log beside it (default `true`).
   */
  readonly record?: boolean
  /**
   * Show the browser errors a dev page reports in a badge on that page, with a Copy prompt button per
   * fix (default `true`). Off, the errors still reach the feed.
   */
  readonly indicator?: boolean
  /** The app runs `createWebApp({ live })`: the same option as the build's (`BuildClientOptions.live`). */
  readonly live?: LiveClientEntry | undefined
  /** The router's server `fetch` module: the same option as the build's (`BuildClientOptions.transport`). */
  readonly transport?: string | undefined
}

export interface ViteDevServer {
  readonly port: number
  stop(): Promise<void>
}

export type { DevAppHooks } from "./dev-session.ts"
export { LAST_ERROR_PATH } from "./diagnostic.ts"
export { normalizeRolldownPlugins } from "./internal/vite-plugin-compat.ts"

// The codegen'd client entry is written here (at the Vite root) so Vite serves + HMRs it.
const DEV_ENTRY = ".nifra-vite-entry.tsx"
const VITE_CLOSE_BOUND_MS = 2000
const POLL_INTERVAL_MS = 80

/** Candidate spellings for Vite's module-graph map. Vite has used native and slash-normalized
 * absolute Windows paths across versions, while watcher events can additionally arrive as a file URL. */
const modulePathCandidates = (path: string): string[] => {
  const native = normalizeFilePath(path)
  const portable = portablePath(path)
  return [...new Set([path, native, portable])]
}

const pathInside = (root: string, path: string): boolean => {
  const rel = relative(resolvePath(root), resolvePath(normalizeFilePath(path)))
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Every file below `dir` as an absolute path. A directory removed mid-walk contributes nothing. */
const filesUnder = (dir: string, into = new Set<string>()): Set<string> => {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return into
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) filesUnder(path, into)
    else into.add(path)
  }
  return into
}

const readNodeBody = async (req: IncomingMessage): Promise<Buffer | undefined> => {
  if (req.method === "GET" || req.method === "HEAD") return undefined
  const chunks: Buffer[] = []
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: binary view/buffer conforms to the expected typed-array contract
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/**
 * An agent request's body, never buffered past `max` bytes. A larger body is drained, not kept, so the
 * client still gets an answer: the session refuses the truncated batch.
 */
const readAgentBody = async (req: IncomingMessage, max: number): Promise<Buffer | undefined> => {
  if (req.method === "GET" || req.method === "HEAD") return undefined
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) continue
    total += chunk.length
    if (total <= max) chunks.push(chunk)
  }
  // One byte past the cap is enough for the session's own size check to refuse it.
  return total > max ? Buffer.alloc(max + 1) : Buffer.concat(chunks)
}

/** Build a Web `Request` from a Node `IncomingMessage` (+ already-read body) for nifra's `app.fetch`. */
function toWebRequest(req: IncomingMessage, body: Buffer | undefined): Request {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") appendJoined(headers, key, value)
    else if (Array.isArray(value)) for (const v of value) headers.append(key, v)
  }
  const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`
  // Assemble init via an `unknown`-typed `body` slot: a Buffer is a valid request body at runtime
  // (Bun/undici), but the named `BodyInit` type only exists under the DOM lib (the root program is
  // DOM-free). `ConstructorParameters<typeof Request>[1]` derives the init type from whichever lib is
  // active, so this type-checks in both the bun and DOM tsconfig programs.
  const init: { method: string; headers: Headers; body?: unknown } = {
    method: req.method ?? "GET",
    headers,
  }
  if (body !== undefined) init.body = body
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to ConstructorParameters<typeof Request>[1] per upstream guard/contract
  return new Request(url, init as ConstructorParameters<typeof Request>[1])
}

/**
 * Node joins a repeated field into one string, and a trailing space there means the last member was
 * empty (each field line is trimmed). `Headers` strips the whitespace around each value it is given,
 * so the empty members are appended one by one to keep the "a, " production shows.
 */
function appendJoined(headers: Headers, name: string, joined: string): void {
  const delimiter = name === "cookie" ? "; " : ", "
  let base = joined
  let empty = 0
  while (base.endsWith(delimiter)) {
    base = base.slice(0, -delimiter.length)
    empty++
  }
  headers.append(name, base)
  for (; empty > 0; empty--) headers.append(name, "")
}

/** The bits of a Node ServerResponse `pipeWebBodyToNode` touches - structural, to avoid a node:http dep here. */
interface NodeResLike {
  /** Set once the socket is gone: `close` has fired, and a write returns `false` for good. */
  readonly destroyed?: boolean
  flushHeaders?(): void
  on(event: "close", cb: () => void): void
  // Optional so a bare sink still fits; without them a full buffer is not waited out.
  once?(event: "drain", cb: () => void): void
  off?(event: "close" | "drain", cb: () => void): void
  write(chunk: Uint8Array): boolean
  end(): void
}

/** Structural slice of a Node response for header writing. */
interface NodeHeaderSink {
  setHeader(name: string, value: string | readonly string[]): void
}

/**
 * Copy a Web `Response`'s headers onto a Node response, emitting EACH `Set-Cookie` as its own header. The
 * `Headers` iterator (and `.get`) join multiple set-cookie values with ", ", which corrupts cookies - e.g.
 * better-auth's `session_token` + `session_data` collapse into one unparseable cookie and the session is
 * silently lost. `getSetCookie()` returns them split; Node's `setHeader` emits one header per array element.
 */
export function applyResponseHeaders(headers: Headers, res: NodeHeaderSink): void {
  for (const [key, value] of headers) {
    if (key.toLowerCase() === "set-cookie") continue
    res.setHeader(key, value)
  }
  const cookies = headers.getSetCookie?.()
  if (cookies && cookies.length > 0) res.setHeader("set-cookie", cookies)
}

/**
 * Stream a Web `Response` body to a Node response chunk-by-chunk. Buffering the whole body (e.g.
 * `arrayBuffer()`) waits for the stream to END - which an open-ended SSE (`text/event-stream`) body never
 * does, so it hung `nifra dev` (the Bun production server streamed it fine). This flushes each chunk as it
 * arrives and cancels the reader if the client disconnects; a finite body just streams its chunk(s) + ends.
 * A write the socket can't take yet is waited out (`drain`) before the next read, so a slow client
 * holds one chunk rather than the whole body.
 */
export async function pipeWebBodyToNode(
  body: ReadableStream<Uint8Array> | null,
  res: NodeResLike,
): Promise<void> {
  if (!body) {
    res.end()
    return
  }
  // A call, so the check after an await is not narrowed by the one before it.
  const destroyed = (): boolean => res.destroyed === true
  // The client left while the app ran: `close` fired before anyone listened, and no `drain` comes.
  if (destroyed()) {
    await body.cancel().catch(() => {})
    return
  }
  const reader = body.getReader()
  res.flushHeaders?.()
  let closed = false
  let wake: (() => void) | undefined
  const onClose = (): void => {
    closed = true
    void reader.cancel().catch(() => {})
    wake?.()
  }
  res.on("close", onClose)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!res.write(value) && !closed && res.once !== undefined) {
        if (destroyed()) {
          onClose()
          break
        }
        let drain!: () => void
        const drained = new Promise<void>((resolve) => {
          drain = resolve
        })
        wake = drain
        res.once("drain", drain)
        await drained
        res.off?.("drain", drain)
        wake = undefined
      }
    }
  } catch {
    // client disconnected mid-stream - the `close` handler already cancelled the reader
  } finally {
    res.off?.("close", onClose)
    reader.releaseLock()
  }
  res.end()
}

/**
 * The npm package a bare module specifier belongs to (`@nifrajs/web-react/client` →
 * `@nifrajs/web-react`, `some-adapter/client` → `some-adapter`), or `undefined` for a path-shaped
 * specifier (relative/absolute), which names no package.
 */
function packageNameOf(specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(specifier))
    return undefined
  const parts = specifier.split("/")
  return specifier.startsWith("@")
    ? parts.length >= 2
      ? `${parts[0]}/${parts[1]}`
      : undefined
    : parts[0]
}

/**
 * Start the Vite-backed dev server: Vite serves/HMRs the client; nifra SSRs each request and Vite
 * injects its HMR client + the framework refresh preamble via `transformIndexHtml`.
 */
export async function createViteDevServer(options: ViteDevServerOptions): Promise<ViteDevServer> {
  const root = resolvePath(options.root ?? process.cwd())
  const routesDir = resolvePath(options.routesDir)
  if (options.allowDuplicateIdentity === true) {
    const parity = await collectIdentityParity(root)
    if (parity.findings.length > 0)
      console.warn(
        `[nifra] identity parity bypassed via --allow-duplicate-identity (${identityParityHeadline(parity.findings.length)}):\n${formatIdentityParityFindings(parity.findings)}\n` +
          "[nifra] dev is continuing, but duplicate module identity can break hydration and framework context - fix the resolution before you ship.",
      )
  } else {
    await assertIdentityParity(root)
  }
  const port = options.port ?? DEFAULT_DEV_PORT

  // Which files are the app's own components, for framework plugins that hot-patch at component
  // granularity (`devHotComponent`). Announced in the environment rather than passed, because the
  // plugin that reads it is constructed by the app, in its own config, before this server exists.
  process.env[DEV_ROOT_ENV] = root
  process.env[DEV_ROUTES_ENV] = routesDir

  // Codegen the client entry with Vite-servable, root-relative specifiers (e.g. `/routes/index.tsx`).
  const toUrl = (file: string): string =>
    `/${relative(root, join(routesDir, file)).replaceAll("\\", "/")}`
  const toRootUrl = (path: string): string => `/${relative(root, path).replaceAll("\\", "/")}`
  const writeClientEntry = (): void => {
    const manifest = discoverRoutes(routesDir)
    writeFileSync(
      resolvePath(root, DEV_ENTRY),
      generateClientEntry(manifest, {
        clientModule: options.clientModule,
        resolve: toUrl,
        live: options.live,
        transport:
          options.transport === undefined ? undefined : toRootUrl(resolvePath(options.transport)),
      }),
    )
  }
  const usePolling = options.poll ?? process.env.CHOKIDAR_USEPOLLING === "1"
  // Listed before the entry is generated, so a file added in between is reconciled again, not lost.
  const routeFiles = usePolling ? filesUnder(routesDir) : new Set<string>()
  writeClientEntry()
  const entryUrl = `/${DEV_ENTRY}`

  // Create our HTTP server FIRST, then hand it to Vite as the HMR WebSocket host (`hmr.server`). In
  // middleware mode Vite would otherwise open a *separate* ws port (24678) - fragile: it conflicts
  // across restarts ("Port undefined is already in use" → the client never connects). Sharing one
  // port means HMR rides the same origin as the app, robust across restarts. The handler closes over
  // `vite`, which is assigned just below before the server starts listening.
  let vite!: ViteLike
  let app: FetchApp
  // Failures, console output, request traces and the discovery record for the agent driving this
  // server, plus the overlay and LAST_ERROR_PATH. Shared with the Bun adapter so they cannot drift.
  const session = createDevSession({
    root,
    pipeline: "vite",
    publicEnvPrefix: options.publicEnvPrefix,
    record: options.record,
    indicator: options.indicator,
  })
  const devHooks: DevAppHooks = {
    onLoaderError: session.onLoaderError,
    routeTiming: session.routeTiming,
  }

  // Refuses backend code before Vite serves or transforms it; held here so a refused module's request
  // is answered with the refusal rather than falling through to the app.
  const zoneGuard = viteZoneGuard(
    (() => {
      const obj: {
        publicEnvPrefix?: string
        appRoot: string
        routesDir: string
        generatedFiles: string[]
      } = {
        appRoot: dirname(routesDir),
        routesDir,
        generatedFiles: [resolvePath(root, DEV_ENTRY)],
      }
      if (options.publicEnvPrefix !== undefined) obj.publicEnvPrefix = options.publicEnvPrefix
      return obj
    })(),
  )

  const server: NodeHttpServer = createHttpServer((req, res) => {
    // Keep this before Vite's middleware: the agent endpoints are owned by nifra, not files or routes.
    if (isDevAgentPath((req.url ?? "/").split("?", 1)[0] ?? "/")) {
      void (async () => {
        try {
          const body = await readAgentBody(req, CLIENT_BATCH_MAX_BYTES)
          const agent = await session.handle(toWebRequest(req, body))
          if (agent === undefined) {
            handleWithVite(req, res)
            return
          }
          res.statusCode = agent.status
          applyResponseHeaders(agent.headers, res)
          res.end(await agent.text())
        } catch (err) {
          // A client that aborts mid-body rejects the read; unhandled, that rejection ends the process.
          if (!req.destroyed) console.error("[nifra/web/vite] dev endpoint failed:", err)
          if (!res.headersSent) res.statusCode = 500
          res.end()
        }
      })()
      return
    }
    handleWithVite(req, res)
  })

  // The app's own WebSocket routes. Vite's HMR socket rides this server with a listener of its own,
  // so its handshakes, and any no app route takes, are left to the other listeners.
  server.on("upgrade", (req, socket, head) => {
    const protocol = req.headers["sec-websocket-protocol"] ?? ""
    if (protocol.includes("vite-hmr") || protocol.includes("vite-ping")) return
    if (!allowsHost(req.headers.host)) {
      socket.on("error", () => {})
      socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
      return
    }
    void upgradeOnNode(app, toWebRequest(req, undefined), req, socket, head)
  })

  /** Vite's own rule for a handshake's Host: a loopback name, or one `server.allowedHosts` lists. */
  function allowsHost(host: string | undefined): boolean {
    if (isLoopbackHost(host)) return true
    const allowed = vite.config?.server?.allowedHosts
    if (allowed === true) return true
    if (allowed === undefined || host === undefined) return false
    let name: string
    try {
      name = new URL(`http://${host}`).hostname
    } catch {
      return false
    }
    return allowed.some(
      (entry) =>
        entry === name ||
        (entry.startsWith(".") && (name === entry.slice(1) || name.endsWith(entry))),
    )
  }

  // Vite's public middleware serves every file under the public directory, dotfiles included. A
  // build ships no hidden file and `serveStatic` refuses one, so a request for
  // `/.env` or `/.git/config` goes to the app here too, as it does in production.
  function isHiddenPublicFile(url: string): boolean {
    const configured = vite.config?.publicDir
    if (configured === undefined || configured === "") return false
    // Vite writes the path with `/`; resolved, it uses the platform's separator like `file`.
    const publicDir = resolvePath(configured)
    let rel: string
    try {
      rel = decodeURIComponent(new URL(url, "http://localhost").pathname).slice(1)
    } catch {
      return false
    }
    const file = resolvePath(publicDir, rel)
    if (!file.startsWith(publicDir + sep) || !existsSync(file)) return false
    if (isHiddenPath(rel)) return true
    // A visible name linking to a hidden file is refused too, as `serveStatic` refuses it.
    try {
      const real = realpathSync(file)
      const realRoot = realpathSync(publicDir)
      return real.startsWith(realRoot + sep) && isHiddenPath(real.slice(realRoot.length + 1))
    } catch {
      return false
    }
  }

  function handleWithVite(req: IncomingMessage, res: ServerResponse): void {
    if (isHiddenPublicFile(req.url ?? "/")) {
      handleWithApp(req, res)
      return
    }
    vite.middlewares(req, res, (error) => {
      // In middleware mode Vite reports a module's transform error to the overlay and passes the
      // request on. A request naming a source file was for a module, never a page: it gets the error,
      // not the app's HTML.
      const url = req.url ?? "/"
      const file = /\.[\w]+(?:[?#]|$)/.test(url) ? zoneGuard.fileForUrl(url) : undefined
      if (error !== undefined || file !== undefined) {
        res.statusCode = 500
        res.setHeader("content-type", "text/plain; charset=utf-8")
        res.setHeader("cache-control", "no-store")
        const reason =
          zoneGuard.refusalFor(url) ??
          (error instanceof Error
            ? error.message
            : `[nifra] ${url} failed to transform; the dev server log has the error`)
        session.buildFailed(error ?? new Error(reason), `${url} failed to transform`)
        res.end(`${reason}\n`)
        return
      }
      // Not a Vite asset → nifra SSR. (`next` runs after Vite declines, so the body is still readable.)
      handleWithApp(req, res)
    })
  }

  function handleWithApp(req: IncomingMessage, res: ServerResponse): void {
    void (async () => {
      try {
        const body = await readNodeBody(req)
        const webRequest = toWebRequest(req, body)
        let overlay = false
        const nifraRes = await session.track(webRequest, async () => {
          try {
            return await app.fetch(webRequest)
          } catch (err) {
            // Source-map the stack first (Vite maps the bundled frames back to your `.ts`), then render
            // the readable dev overlay instead of a bare text dump. Dev-only - production maps to `_error`.
            if (err instanceof Error) vite.ssrFixStacktrace(err)
            overlay = true
            return new Response(
              session.failure(err, { method: req.method ?? "GET", url: req.url ?? "/" }),
              { status: 500, headers: { "content-type": "text/html; charset=utf-8" } },
            )
          }
        })
        const contentType = nifraRes.headers.get("content-type") ?? ""
        res.statusCode = nifraRes.status
        const requestId = nifraRes.headers.get(DEV_REQUEST_ID_HEADER)
        if (requestId !== null) res.setHeader(DEV_REQUEST_ID_HEADER, requestId)
        if (overlay || session.isOverlay(nifraRes)) {
          res.setHeader("content-type", "text/html; charset=utf-8")
          res.end(await nifraRes.text())
          return
        }
        if (!contentType.includes("text/html")) {
          // Data / redirect / asset response - pass through untouched, streamed (SSE-safe). Set-Cookie is
          // emitted per-header so multi-cookie responses (e.g. better-auth sessions) aren't collapsed.
          applyResponseHeaders(nifraRes.headers, res)
          await pipeWebBodyToNode(nifraRes.body, res)
          return
        }
        // Inject Vite's HMR client + the framework's refresh preamble into the SSR'd HTML, keeping the
        // app's headers (cookies, CSP, cache-control) as the Bun pipeline does.
        const headers = new Headers(nifraRes.headers)
        headers.delete("content-length") // the body grows with Vite's tags
        const page = session.decorateHtml(webRequest, await nifraRes.text(), headers, requestId)
        const html = admitViteTags(await vite.transformIndexHtml(req.url ?? "/", page), headers)
        applyResponseHeaders(headers, res)
        res.setHeader("content-type", "text/html; charset=utf-8")
        res.end(html)
      } catch (err) {
        // A failure past the app (reading the body, Vite's HTML transform): same overlay, same feed.
        if (err instanceof Error) vite.ssrFixStacktrace(err)
        const html = session.failure(err, { method: req.method ?? "GET", url: req.url ?? "/" })
        res.statusCode = 500
        res.setHeader("content-type", "text/html; charset=utf-8")
        res.end(html)
      }
    })()
  }

  // `conditions: ["bun"]` makes Vite resolve nifra's workspace packages (`@nifrajs/web-react/client`, …) to
  // their TS **source** - so the dev server needs no prior `dist` build of the adapter packages.
  //
  // That covers the CLIENT half only: Vite resolves SSR through `ssr.resolve.*`, which ignores
  // `resolve.conditions`. Left at its defaults, SSR resolves a package's `default` export (`dist/…`)
  // while the app's own imports of the same package run under Bun and resolve the `bun` export
  // (`src/…`). Two consequences, both real bugs:
  //   1. The adapter package loads TWICE - the app's Bun import (the adapter passed to `createWebApp`)
  //      and the route modules' Vite-SSR import - so `createContext` runs twice and the routing hooks
  //      (`useSearch`/`useParams`/`useLocation`) read a context the render never provided: they
  //      SSR-render their EMPTY defaults in dev while the loader (same request!) sees the real values.
  //   2. SSR reads `dist`, which nothing in the dev loop rebuilds - a stale `dist` then 500s inside
  //      framework code and reads exactly like a framework regression.
  // Fix, below: `ssr.resolve.{conditions,externalConditions}` mirror the client conditions (so SSR
  // resolves the same files Bun does), and the adapter package + `@nifrajs/web` are `ssr.external`
  // (so Bun's OWN module cache serves them to route modules - one instance, one `RouterContext`).
  const resolveConditions = [
    ...(options.conditions ?? []),
    "bun",
    "module",
    "browser",
    "development",
  ]
  // SSR must not pick `browser` builds; otherwise identical to the client list so both halves agree.
  const ssrConditions = [...(options.conditions ?? []), "bun", "module", "node", "development"]
  // The adapter package (from `clientModule`, e.g. `@nifrajs/web-react/client` → `@nifrajs/web-react`)
  // - identity-sensitive (its `RouterContext` must be the ONE the Bun-imported adapter provides). A
  // path-shaped `clientModule` (tests) names no package; there is then nothing to externalize.
  const adapterPackage = packageNameOf(options.clientModule)
  const ssrExternal = [...(adapterPackage !== undefined ? [adapterPackage] : []), "@nifrajs/web"]
  // The feed writes its record and log under `.nifra/`: watching them would turn every log flush into
  // a "file change" that re-creates the app and marks every entry stale.
  const watch: { ignored: RegExp[]; usePolling?: boolean; interval?: number } = {
    ignored: [DEV_SERVER_FILES],
  }
  // Poll when native fs events aren't delivered (containers/sandboxes).
  if (usePolling) {
    watch.usePolling = true
    watch.interval = POLL_INTERVAL_MS
  }
  // Never `import("vite")` directly here: the guard in `importVite` has to run first, and the dev
  // server importing vite unguarded is precisely what poisoned the module for the whole process.
  const viteModule = await importVite<ViteModule>()
  const { createServer } = viteModule
  // Under rolldown-vite (Vite 8+), framework plugins' stale `optimizeDeps.rollupOptions` warns on every start.
  const plugins = normalizeRolldownPlugins(
    options.plugins ?? [],
    viteModule.rolldownVersion !== undefined,
  )
  vite = await createServer(
    (() => {
      const obj: NonNullable<Parameters<typeof createServer>[0]> = {
        root,
        envPrefix: vitePublicEnvPrefix(options.publicEnvPrefix),
        appType: "custom",
        server: {
          middlewareMode: true,
          hmr: { server },
          watch,
        },
        plugins: [zoneGuard, viteServerFnStub(), ...plugins],
        optimizeDeps: { entries: [DEV_ENTRY] },
        resolve: {
          conditions: resolveConditions,
          // Dedupe each framework runtime to ONE copy. In a multi-root workspace a shared package can pull
          // react/react-dom (or preact, or svelte) from a SIBLING app's node_modules, so the dev server
          // loads two cores → a second hook dispatcher/options global → `resolveDispatcher().useState` null
          // on any hook-using route (the error points at the component, not the resolution - brutal to
          // diagnose). Same policy table the production builds read, so dev matches prod. No-op per
          // framework the app does not use (the package simply isn't present to dedupe).
          // The app's single-copy declaration pins its packages the same way.
          dedupe: [...viteDedupePackages(), ...singleCopyPackageNames(root)],
        },
        ssr: {
          // Explicit listing forces external even for workspace-LINKED packages (Vite's default keeps
          // linked deps internal), so a monorepo dev run gets the same single-instance guarantee as an
          // npm-installed one.
          external: ssrExternal,
          resolve: {
            // Non-externalized deps (a workspace-linked package, say): Vite's runner evaluates them, but
            // from the same files Bun would pick - `bun`-conditioned source, never a stale `dist`.
            conditions: ssrConditions,
            // Externalized deps: Vite resolves the specifier, Bun imports the result. `bun` first so the
            // resolved file IS the one already in Bun's module cache (one evaluation, shared context).
            externalConditions: ssrConditions,
          },
        },
        css: {
          modules: {
            // Vite ships its own CSS-Modules naming (`_name_<base64>`); the Bun pipeline and every
            // `nifra build` use `scopedName`. Left alone, one class is called two different things
            // depending on which pipeline served it, so a selector written against a generated name works
            // in dev and vanishes in production - and the two dev pipelines disagree with each other. The
            // name is defined once, in the plugin, and Vite is handed that definition.
            generateScopedName: (name: string, filename: string): string =>
              scopedName(reproduciblePath(filename), name),
          },
        },
      }
      if (options.publicDir !== undefined) obj.publicDir = options.publicDir
      if (options.define) obj.define = options.define
      return obj
    })(),
  )
  // Vite resolves before chokidar necessarily finishes its initial scan. Do not expose the
  // dev server until that scan is complete: a route created immediately after startup must be
  // observed as a change, not folded into the ignored initial snapshot on slower filesystems.
  const watcherReady = new Promise<void>((resolve) => {
    let settled = false
    const markReady = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    vite.watcher.on("ready", markReady)
    // createServer() can return after chokidar has emitted `ready`, especially on fast local
    // filesystems. Chokidar exposes this state in its structural type so we can cover that case
    // without a startup timeout or a false-positive partial directory snapshot.
    if (vite.watcher._readyEmitted === true) markReady()
  })

  const ssrLoad = (absolutePath: string): Promise<unknown> => vite.ssrLoadModule(absolutePath)
  // Published so an ADAPTER can reach this graph too. Route modules already load through it; an
  // adapter that has to load a compiled asset of its own on the server (`@nifrajs/web-svelte` and its
  // `Chain.svelte`) would otherwise take it from the runtime, which has no compiler for it and no
  // reason to agree with Vite about which copy of the framework runtime it renders through.
  setSsrModuleLoader(ssrLoad)
  app = await options.createApp(entryUrl, ssrLoad, devHooks)

  // Evict a changed file from the SSR graph together with every module that (transitively) imports it,
  // BEFORE re-creating the app. Vite re-evaluates a directly-changed module on its own, but a parent
  // that merely imports the changed leaf keeps its cached SSR bindings - so the re-imported entry walks
  // a graph that is fresh at the leaf and stale everywhere above it. That is what surfaces downstream as
  // phantom hydration mismatches (SSR renders through an old module, the client through the new one) and
  // stale i18n catalogs. Invalidating the importer closure makes the next `ssrLoadModule(entry)` re-walk
  // the whole affected subtree. `importers` is the client+SSR union, so this over-invalidates slightly;
  // in a dev server that only costs a re-evaluation, never correctness.
  const invalidateImporterClosure = (path: string): void => {
    const graph = vite.moduleGraph
    if (graph === undefined) return
    const seen = new Set<ViteModuleNode>()
    const stack: ViteModuleNode[] = []
    for (const candidate of modulePathCandidates(path)) {
      const roots = graph.getModulesByFile(candidate)
      if (roots !== undefined) stack.push(...roots)
    }
    if (stack.length === 0) return
    for (let mod = stack.pop(); mod !== undefined; mod = stack.pop()) {
      if (seen.has(mod)) continue
      seen.add(mod)
      graph.invalidateModule(mod)
      for (const importer of mod.importers) stack.push(importer)
    }
  }

  // Re-create the app on change so a hard reload picks up a route ADD/REMOVE (the manifest comes
  // from a directory scan, which `ssrLoadModule` cannot invalidate). Module CONTENT is re-evaluated by
  // Vite plus the importer-closure invalidation above; no version counter against Bun's import cache is
  // needed anymore, the way the old `importQuery` cache-buster was.
  let refreshVersion = 0
  const refreshApp = (path?: string): void => {
    if (path !== undefined) invalidateImporterClosure(path)
    const version = ++refreshVersion
    Promise.resolve(options.createApp(entryUrl, ssrLoad, devHooks))
      .then((next) => {
        if (version === refreshVersion) app = next
      })
      .catch((err) => {
        console.error("[nifra/web/vite] app re-create failed:", err)
        session.buildFailed(err, "app re-create failed")
      })
  }
  vite.watcher.on("change", (path) => {
    session.markChange()
    refreshApp(normalizeFilePath(path))
  })
  const onAddUnlink = (event: "add" | "unlink", path: string): void => {
    const filePath = normalizeFilePath(path)
    const inRoutes = pathInside(routesDir, filePath)
    if (inRoutes && usePolling) {
      const file = resolvePath(filePath)
      // Whichever of the watcher and the rescan below reports a route file first handles it.
      if (routeFiles.has(file) === (event === "add")) return
      if (event === "add") routeFiles.add(file)
      else routeFiles.delete(file)
    }
    session.markChange()
    if (inRoutes) {
      writeClientEntry()
      // A newly added route is not in Vite's module graph yet, so invalidating only the
      // route path cannot evict the cached generated entry that imports the route. Evict the
      // generated entry after rewriting it before recreating the SSR app; this also prevents
      // an unlink refresh from briefly loading an entry that still references the deleted file.
      invalidateImporterClosure(resolvePath(root, DEV_ENTRY))
    }
    refreshApp(filePath)
  }
  for (const event of ["add", "unlink"] as const) {
    vite.watcher.on(event, (path) => onAddUnlink(event, path))
  }
  // Chokidar reports ready before the poller has taken its baseline stat of a directory (Bun's
  // fs.watchFile takes it asynchronously), and a route added or removed in that gap is folded into the
  // baseline and never reported. The manifest comes from a directory scan, so a scan diffed against the
  // route files already handled recovers those events.
  const reconcileRouteFiles = (): void => {
    const onDisk = filesUnder(routesDir)
    try {
      for (const file of onDisk) if (!routeFiles.has(file)) onAddUnlink("add", file)
      for (const file of [...routeFiles]) if (!onDisk.has(file)) onAddUnlink("unlink", file)
    } catch (err) {
      console.error("[nifra/web/vite] route rescan failed:", err)
      session.buildFailed(err, "route rescan failed")
    }
  }
  await watcherReady

  try {
    await listenOrExplain(server, port, "127.0.0.1")
  } catch (err) {
    // Nothing is listening, but Vite is fully up by now - watchers, the dep optimizer, its own sockets -
    // and every one of those keeps the event loop alive. Left open, the process prints the diagnosis and
    // then HANGS on it, which is worse than the raw crash this guard replaced: the user sees a dev server
    // that appears to be starting. Tear Vite down so the failure is terminal.
    await vite.close().catch(() => {})
    session.stop()
    throw err
  }
  // Report the port actually BOUND, not the one requested. They differ for `port: 0`, which is how you
  // ask the OS for a free one - the correct thing to do in a test or when running several apps at once.
  // Echoing the request back would return a literal 0, which connects to nothing.
  const address = server.address()
  const boundPort = typeof address === "object" && address !== null ? address.port : port
  session.listening(boundPort)
  const routeRescan = usePolling ? setInterval(reconcileRouteFiles, POLL_INTERVAL_MS) : undefined
  return {
    port: boundPort,
    stop: async () => {
      clearInterval(routeRescan)
      session.stop()
      // Cleared with the server that owns it: the slot is process-global, so a stopped server leaving
      // its loader behind would hand the next one's adapter a graph that is closed (tests start and
      // stop several dev servers in one process).
      setSsrModuleLoader(undefined)
      server.close()
      // Vite (8.2) never settles a first dependency optimization that close() cuts short, and close()
      // waits on it for good. Everything else closes in parallel, so only that wait is bounded.
      let bound: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        vite.close(),
        new Promise<void>((resolve) => {
          bound = setTimeout(resolve, VITE_CLOSE_BOUND_MS)
        }),
      ])
      clearTimeout(bound)
    },
  }
}
