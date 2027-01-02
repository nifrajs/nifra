/**
 * Bundle-size benchmark - **deterministic** (no load test, no box noise; bytes are bytes).
 *
 *   bun run bench:size
 *   bun run bench:size --attribution
 *
 * Measures the **server footprint**: a trivial 2-route JSON server per framework (nifra / Hono /
 * Elysia / raw `Bun.serve`) bundled with `Bun.build({ minify: true })` and gzipped - what actually
 * ships in your deploy artifact (the framework's own code, tree-shaken; not the package install size).
 *
 * Honest by construction: identical app shape per row, same minifier, raw + gzip both shown, the raw
 * `Bun.serve` floor included. Versions are whatever's installed (printed below). (Client/hydration
 * payload is a separate axis - see SSR-BENCHMARKS.md's "client JS" column + /docs/frameworks.)
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { gzipSync } from "bun"
import { kitEntries } from "../../scripts/kit-entry.ts"
import { aotPlugin } from "../elysia/plugin.ts"
import { benchmarkTarget } from "../target.ts"

const selected = benchmarkTarget(process.argv.slice(2))

const here = dirname(Bun.fileURLToPath(import.meta.url))
const root = resolve(here, "../..")
const tmp = join(here, ".tmp") // inside bench/ so node_modules (workspace @nifrajs/* + hono/elysia) resolve
const CHECK = process.argv.includes("--check")
const ATTRIBUTION = process.argv.includes("--attribution")
mkdirSync(tmp, { recursive: true })

const kb = (n: number): string => `${(n / 1024).toFixed(1)} KB`
const pad = (s: string, n: number): string => s.padEnd(n)

interface Size {
  readonly label: string
  readonly min: number
  readonly gz: number
  readonly inputs?: Readonly<Record<string, number>>
}

interface Metafile {
  readonly outputs: Readonly<
    Record<
      string,
      { readonly inputs?: Readonly<Record<string, { readonly bytesInOutput: number }>> }
    >
  >
}

function displayInput(input: string): string {
  const absolute = input.startsWith("/") ? input : resolve(root, input)
  return relative(root, absolute) || "."
}

async function measure(
  label: string,
  source: string,
  opts: {
    target: "bun" | "browser"
    external?: string[]
    conditions?: string[]
    attribution?: boolean
  },
): Promise<Size | null> {
  const entry = join(tmp, `${label.replace(/[^a-z0-9]/gi, "_")}.tsx`)
  writeFileSync(entry, source)
  let built: Awaited<ReturnType<typeof Bun.build>>
  try {
    built = await Bun.build({
      entrypoints: [entry],
      target: opts.target,
      minify: true,
      // Model a real production bundle: vite/esbuild/webpack/next and `bun build --production` all
      // inject this define, so framework dev-only branches (guarded by `process.env.NODE_ENV`)
      // dead-code-eliminate. Measuring without it over-counts what actually ships.
      define: { "process.env.NODE_ENV": '"production"' },
      // Elysia 2 is measured the way it ships: compiled ahead of time.
      ...(source.includes('from "elysia"') && opts.target === "bun"
        ? { plugins: [aotPlugin(entry, { target: "bun" })] }
        : {}),
      ...(opts.attribution ? { metafile: true } : {}),
      ...(opts.external ? { external: opts.external } : {}),
      ...(opts.conditions ? { conditions: opts.conditions } : {}),
    })
  } catch (err) {
    // Unresolvable dep (e.g. an adapter the bench doesn't depend on) → skip the row, don't crash.
    console.error(
      `  ✗ ${label} skipped: ${err instanceof Error ? err.message.split("\n")[0] : err}`,
    )
    return null
  }
  if (!built.success) {
    console.error(`  ✗ ${label} failed:\n${built.logs.map(String).join("\n")}`)
    return null
  }
  let src = ""
  for (const o of built.outputs) src += await o.text()
  if (!opts.attribution)
    return {
      label,
      min:
        process.argv.includes("--bare-bytes") || process.argv.includes("--feature-bytes")
          ? Buffer.byteLength(src)
          : src.length,
      gz: gzipSync(Buffer.from(src)).length,
    }

  const metafile = (built as typeof built & { metafile?: Metafile }).metafile
  if (!metafile)
    throw new Error(`Bundle attribution requested for ${label}, but Bun returned no metafile`)
  const inputs: Record<string, number> = {}
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, info] of Object.entries(output.inputs ?? {})) {
      if (info.bytesInOutput <= 0) continue
      const name = displayInput(input)
      inputs[name] = (inputs[name] ?? 0) + info.bytesInOutput
    }
  }
  return { label, min: src.length, gz: gzipSync(Buffer.from(src)).length, inputs }
}

function attributionTable(rows: ReadonlyArray<Size>): void {
  const labels = rows.map((row) => row.label)
  const inputNames = new Set<string>()
  for (const row of rows) for (const input of Object.keys(row.inputs ?? {})) inputNames.add(input)
  const inputs = [...inputNames].sort((a, b) => {
    const totalA = rows.reduce((sum, row) => sum + (row.inputs?.[a] ?? 0), 0)
    const totalB = rows.reduce((sum, row) => sum + (row.inputs?.[b] ?? 0), 0)
    return totalB - totalA || a.localeCompare(b)
  })
  const inputWidth = Math.max(42, ...inputs.map((input) => input.length + 2))
  const columnWidths = labels.map((label) => Math.max(12, label.length + 2))
  const cell = (value: string, width: number): string => value.padEnd(width)
  console.log("\n## Bundle attribution - minified output bytes by input\n")
  console.log(
    `  ${cell("input", inputWidth)}${labels.map((label, i) => cell(label, columnWidths[i] as number)).join("")}`,
  )
  for (const input of inputs) {
    console.log(
      `  ${cell(input, inputWidth)}${rows.map((row, i) => cell(String(row.inputs?.[input] ?? 0), columnWidths[i] as number)).join("")}`,
    )
  }
  console.log(
    `  ${cell("TOTAL", inputWidth)}${rows.map((row, i) => cell(String(Object.values(row.inputs ?? {}).reduce((sum, bytes) => sum + bytes, 0)), columnWidths[i] as number)).join("")}`,
  )
  console.log(
    "\nInputs are minified bytes attributed by Bun's metafile; shared bytes are not additive across rows.",
  )
}

function table(title: string, rows: ReadonlyArray<Size>, baseline?: string): void {
  console.log(`\n## ${title}\n`)
  const top = Math.max(...rows.map((r) => r.gz))
  const base = baseline ? rows.find((r) => r.label === baseline) : undefined
  const labelWidth = Math.max(16, ...rows.map((row) => row.label.length + 2))
  console.log(`  ${pad("", labelWidth)}${pad("minified", 12)}${pad("gzipped", 12)}bar`)
  for (const r of [...rows].sort((a, b) => a.gz - b.gz)) {
    const bar = "█".repeat(Math.round((r.gz / top) * 24))
    const rel = base && base.gz > 0 ? `  ${(r.gz / base.gz).toFixed(1)}× ${baseline}` : ""
    console.log(
      `  ${pad(r.label, labelWidth)}${pad(kb(r.min), 12)}${pad(kb(r.gz), 12)}${bar}${rel}`,
    )
  }
}

// ── 1. Server footprint ───────────────────────────────────────────────────────────────────────
const SERVER: Record<string, string> = {
  "bun-raw": `const routes = { "/": () => Response.json({ hello: "world" }) }
export default { fetch(req: Request) { const u = new URL(req.url); return (routes as Record<string, () => Response>)[u.pathname]?.() ?? new Response("nf", { status: 404 }) } }`,
  nifra: `import { server } from "@nifrajs/core/server"
export default server().get("/", () => ({ hello: "world" })).get("/users/:id", (c) => ({ id: c.params.id }))`,
  hono: `import { Hono } from "hono"
export default new Hono().get("/", (c) => c.json({ hello: "world" })).get("/users/:id", (c) => c.json({ id: c.req.param("id") }))`,
  elysia: `import { Elysia } from "elysia"
export default new Elysia().get("/", () => ({ hello: "world" })).get("/users/:id", ({ params }: { params: { id: string } }) => ({ id: params.id }))`,
}

const ATTRIBUTION_ROWS: Record<string, string> = {
  bare: SERVER.nifra as string,
  "+node": `import { server } from "@nifrajs/core/server"
import { nodeDirect } from "@nifrajs/core/node-direct"
export default server().use(nodeDirect()).get("/", () => ({ hello: "world" })).get("/users/:id", (c) => ({ id: c.params.id }))`,
  "+websocket": `import { server } from "@nifrajs/core/server"
import { websocket } from "@nifrajs/core/ws"
export default server().use(websocket()).get("/", () => ({ hello: "world" })).get("/users/:id", (c) => ({ id: c.params.id })).ws("/chat", { message: (ws, data) => ws.send(data) })`,
}

// Feature rows pin the marginal cost of optional lanes and validator choices. Keep these app shapes
// intentionally tiny and deterministic: the point is to catch accidental runtime reachability, not to
// model a whole production service.
const NIFRA_FEATURES: Record<string, string> = {
  "nifra-bare": SERVER.nifra as string,
  "nifra-idempotency": `import { server } from "@nifrajs/core/server"
import { idempotency } from "@nifrajs/core/idempotency-plugin"
export default server().use(idempotency()).post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, () => ({ ok: true }))`,
  "nifra-effect-ledger": `import { server } from "@nifrajs/core/server"
import { effectLedger } from "@nifrajs/core/effect-ledger"
import { useCapability } from "@nifrajs/core/capabilities"
export default server().use(effectLedger({ sink: () => {} })).post("/write", { capabilities: ["db.write"] }, (c) => { useCapability(c, "db.write"); return { ok: true } })`,
  "nifra-sse": `import { server } from "@nifrajs/core/server"
import { streaming } from "@nifrajs/core/sse"
const event = { "~standard": { version: 1, vendor: "bench", validate: (value: unknown) => ({ value }) } } as const
export default server().use(streaming()).sse("/events", { sse: event }, (_c, stream) => stream.close())`,
  "nifra-mcp": `import { server } from "@nifrajs/core/server"
import { mcp } from "@nifrajs/core/mcp"
const input = { "~standard": { version: 1, vendor: "bench", validate: (value: unknown) => ({ value }) } } as const
export default server().use(mcp()).tool("ping", { description: "Ping", input }, () => ({ ok: true }))`,
  "nifra-valibot": `import { server } from "@nifrajs/core/server"
import * as v from "valibot"
const body = v.object({ name: v.string(), age: v.number() })
export default server().post("/users", { body }, (c) => ({ name: c.body.name }))`,
  "nifra-typebox-t": `import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema"
const body = t.object({ name: t.string(), age: t.number() })
export default server().post("/users", { body }, (c) => ({ name: c.body.name }))`,
  // Upload row: `t` from the form subpath, which adds the file constructors, the byte-signature
  // table and the multipart reader on top of the `nifra-typebox-t` row. None of it may become
  // reachable from `nifra-typebox-t` or `nifra-bare`.
  "nifra-typebox-form": `import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema/form"
const body = t.form({ name: t.string(), avatar: t.file({ accept: ["image/png"] }) })
export default server().post("/users", { body }, (c) => ({ name: c.body.name }))`,
  // Leaf-import row, not a server row: pins the marginal cost of reaching for the review leaf.
  // `@nifrajs/agent-review` must stay dependency-minimal and off the request path - it is composed
  // by `nifra review`, never imported by `core`/`client`/`schema`/`web` or any runtime adapter.
  // A budget break here means the leaf gained a runtime dependency or became reachable from the
  // kernel, both of which are regressions, not repricings.
  "nifra-agent-review": `import { composeReviewReport, digestReviewReport } from "@nifrajs/agent-review"
console.log(typeof composeReviewReport, typeof digestReviewReport)`,
  // Browser row, not a server row: everything the generated client entry imports, which is the
  // router store, history and link interception, head updates and form handling. It is the payload a
  // page ships before any framework adapter, so a route-tree or navigation feature that lands in it
  // is paid by every visitor. The whole namespace is kept so the row does not depend on which
  // exports a given app happens to use.
  "nifra-web-client": `import * as client from "@nifrajs/web/client"
console.log(client)`,
  // Browser row: the whole `@nifrajs/i18n` root (formatter, locale registry, negotiation, the locale
  // cookie), which a translated page ships to every visitor. Routing and the detector are subpaths
  // and must stay out of it.
  "nifra-i18n": `import * as i18n from "@nifrajs/i18n"
console.log(i18n)`,
}

/** Rows bundled for the browser. Every other feature row is a server bundle. */
const BROWSER_FEATURES: ReadonlySet<string> = new Set(["nifra-web-client", "nifra-i18n"])

// Each ceiling is the measured gzip size rounded up to the next 0.1 KB, tight enough that a newly
// reachable optional subsystem fails CI. A commit that raises one states the measured cost.
// The direct synchronous Web path for schema-free routes with one derive and one before (and at
// most one after) improved Bun 1.4.4 app.fetch medians from 481.3 to 470.3 ns/op (-2.3%) and from
// 503.4 to 486.9 ns/op (-3.3%). A/B used 9 fresh processes, 7 rounds of 120,000 requests, 20,000
// warmups, rotated arms, and control B/A of +1.5% and +0.3%. The bare gzip bundle grew 39,698 ->
// 39,861 B; the crossed caps below advance only to the next 0.1 KiB step that fits.
const FEATURE_GZIP_BUDGET_KB: Readonly<Record<string, number>> = {
  // Lazy trailers survive mounted request copies and an existing decoration can still override them.
  // Bun 1.4.4 gzip crossed eight caps, each advanced by the minimum 0.1 KiB increment.
  // onRequest + onError hook boundaries and the QUERY method: bare 36,411 -> 36,668 B, mcp 36,694 ->
  // 36,934, sse 37,287 -> 37,535 (+214 / +29 / +14 B on bare, Bun 1.4.3).
  // Guards registered after a `beforeHandler` hook still run first, so an idempotency replay waits
  // for every guard: bare 36,746 -> 36,814 B, effect-ledger 38,789 -> 38,833, valibot 37,756 ->
  // 37,801 (Bun 1.4.3); only these three caps are crossed.
  // Bun's prototype-guard cursor stack, selected at load and dead elsewhere: bare 36,811 -> 36,880 B,
  // idempotency 41,247 -> 41,328, effect-ledger 38,832 -> 38,921, mcp 37,065 -> 37,143, sse 37,664 ->
  // 37,756 (Bun 1.4.2); +0.1 KiB on the five caps it crosses.
  // The fixes the runtime differential found (body read failures, the standard multipart parser,
  // ws.close() argument checks and close reports, JSON byte-order marks, unparseable Hosts): bare
  // 36,838 -> 37,308 B, idempotency 41,285 -> 41,752, effect-ledger 38,871 -> 39,355, mcp 37,105 ->
  // 37,581, sse 37,715 -> 38,197, valibot 37,838 -> 38,317, typebox-form 67,023 -> 68,149 (Bun 1.4.3).
  // An HTTP/1.0 request with no Host served as localhost on Bun, its target resolved: bare
  // 37,345 -> 37,422 B, effect-ledger 39,393 -> 39,454, mcp 37,617 -> 37,689, valibot 38,354 ->
  // 38,413, typebox-form 68,184 -> 68,264 (Bun 1.4.3); +0.1 KiB on the five caps it crosses.
  // General-lifecycle JSON with untouched controls and no response hook takes the fused renderer:
  // bare 37,428 -> 37,480 B, idempotency 41,834 -> 41,897, sse 38,296 -> 38,355, typebox-form
  // 68,298 -> 68,347 (Bun 1.4.4); +0.1 KiB on the four caps it crosses.
  // `authenticate()` stages gate the `mount()` and `mountFetch()` handlers registered after them,
  // WebSocket upgrades included: bare 37,480 -> 37,855 B, idempotency 41,920 -> 42,273,
  // effect-ledger 39,524 -> 39,870, sse 38,356 -> 38,743, mcp 37,752 -> 38,122, valibot 38,500 ->
  // 38,853, typebox-form 68,364 -> 68,734 (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step.
  // Preserve mount authentication metadata and make auth refusals terminal: measured 37,907 B
  // bare, 42,328 B idempotency, 68,853 B typebox-form (Bun 1.4.4). Only these three caps cross;
  // each takes the next 0.1 KiB ceiling, including the schema issue-path fix in typebox-form.
  // `onStopping()` hooks and `stop({ delayMs })`, so readiness fails before the drain: bare 37,907 ->
  // 38,018 B, idempotency 42,328 -> 42,427, effect-ledger 39,919 -> 40,029, mcp 38,179 -> 38,290,
  // sse 38,790 -> 38,894, valibot 38,902 -> 38,998, typebox-form 68,853 -> 68,957 (Bun 1.4.4); each
  // crossed cap takes the next 0.1 KiB step.
  // A `bigint` in a JSON answer written as its decimal string, and the registration step a
  // `t.bytes()` response field takes around the handler and the hooks that answer in its place (its
  // base64 walk ships only with `t`): bare 38,018 -> 38,326 B, idempotency 42,427 -> 42,708,
  // effect-ledger 40,029 -> 40,337, sse 38,894 -> 39,179, mcp 38,290 -> 38,593, valibot 38,998 ->
  // 39,288, typebox-t 63,958 -> 65,228, typebox-form 68,957 -> 70,229 (Bun 1.4.4); each crossed cap
  // takes the next 0.1 KiB step.
  // A route's query, headers and cookies schemas swapped at registration for the text form a schema
  // offers: bare 38,326 -> 38,394 B, idempotency 42,708 -> 42,779, effect-ledger 40,337 -> 40,401,
  // sse 39,179 -> 39,251, mcp 38,593 -> 38,657, valibot 39,288 -> 39,361, typebox-t 65,228 -> 65,348,
  // typebox-form 70,229 -> 70,319 (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step.
  // A route that sets a header, cookie or status with no response hook skips the resident-body
  // record: bare 38,394 -> 38,427 B, idempotency 42,779 -> 42,815, effect-ledger 40,401 -> 40,440,
  // sse 39,251 -> 39,282, mcp 38,657 -> 38,694, valibot 39,361 -> 39,399, typebox-t 65,348 ->
  // 65,376, typebox-form 70,319 -> 70,358 (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step.
  // Bun's Host check behind `validateHost`: bare 38,427 -> 38,453 B, idempotency 42,815 -> 42,850,
  // effect-ledger 40,440 -> 40,468, sse 39,282 -> 39,315, mcp 38,694 -> 38,714, valibot 39,399 ->
  // 39,425, typebox-t 65,376 -> 65,416, typebox-form 70,358 -> 70,396 (Bun 1.4.4); each crossed cap
  // takes the next 0.1 KiB step.
  // GET and HEAD slots in Bun's table skip the body-cap wrapper: bare 38,453 -> 38,472 B, idempotency
  // 42,850 -> 42,874, effect-ledger 40,468 -> 40,488, sse 39,315 -> 39,333, mcp 38,714 -> 38,732,
  // valibot 39,425 -> 39,441, typebox-t 65,416 -> 65,436, typebox-form 70,396 -> 70,416 (Bun 1.4.4);
  // only the sse and typebox-t caps are crossed.
  // That GET/HEAD skip together with the request-locals link and t.date() below: bare 38,514 B,
  // effect-ledger 40,554, typebox-form 72,301 (Bun 1.4.4); these three caps take the next 0.1 KiB step.
  // A Bun request's idle-timeout control for `withIdleTimeout()`, and the per-request Bun platform
  // built as a class: bare 38,453 -> 38,566 B, idempotency 42,850 -> 42,978, effect-ledger 40,468 ->
  // 40,592, sse 39,315 -> 39,435, mcp 38,714 -> 38,842, valibot 39,425 -> 39,550, typebox-t 65,416 ->
  // 65,557, typebox-form 70,396 -> 70,526 (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step
  // that fits.
  // listen()'s `static` handler in front of Bun's table and fetch: bare 38,566 -> 38,647 B,
  // idempotency 42,978 -> 43,069, effect-ledger 40,592 -> 40,686, sse 39,435 -> 39,521, mcp 38,842 ->
  // 38,939, valibot 39,550 -> 39,637, typebox-t 65,557 -> 65,640, typebox-form 70,526 -> 70,614
  // (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step that fits.
  // The idle-timeout control and listen()'s `static` merged with all of the above: bare 38,773 B,
  // idempotency 43,539, effect-ledger 40,790, sse 39,621, mcp 39,029, valibot 39,739, typebox-t
  // 67,584, typebox-form 72,561 (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step that fits.
  // A plain `Date` in a JSON answer written ahead of the serializer when the first row holds one:
  // bare 38,472 -> 38,862 B, idempotency 43,247 -> 43,629, effect-ledger 40,488 -> 40,892, sse
  // 39,333 -> 39,722, mcp 38,732 -> 39,131, valibot 39,438 -> 39,858, typebox-t 65,436 -> 65,833,
  // typebox-form 70,416 -> 70,797 (Bun 1.4.4); each crossed cap takes the next 0.1 KiB step.
  // That writer reading each getter once, the accessor check and the copy-first walk: bare 38,862 ->
  // 38,920 B, sse 39,722 -> 39,786, typebox-t 65,833 -> 65,915, typebox-form 70,797 -> 70,865
  // (Bun 1.4.4); only these four caps are crossed.
  // The Date writer on top of the request-locals, response-contract and t.date() work: bare 39,025 B,
  // idempotency 43,785, effect-ledger 41,026, sse 39,892, mcp 39,297, valibot 40,018, typebox-t
  // 67,811, typebox-form 72,778 (Bun 1.4.4); each cap takes the next 0.1 KiB step.
  // That writer copying only what the engine tags a plain object, and lists, and sharing its Date,
  // `__proto__` and plain-record helpers with the contract lane and canonical JSON: bare 39,025 -> 39,096
  // B, idempotency 43,785 -> 43,853, effect-ledger 41,026 -> 41,133, sse 39,892 -> 39,970, mcp 39,297 ->
  // 39,373, valibot 40,018 -> 40,098, typebox-t 67,811 -> 67,895, typebox-form 72,778 -> 72,836 (Bun
  // 1.4.4); each cap crossed takes the next 0.1 KiB step.
  // The idle-timeout control and listen()'s `static` merged with the Date writer: bare 39,297 B,
  // idempotency 44,079, effect-ledger 41,333, sse 40,173, mcp 39,570, valibot 40,301, typebox-t
  // 68,108, typebox-form 73,080 (Bun 1.4.4); each cap takes the next 0.1 KiB step that fits.
  // Fused lanes for any mix of derive, before and after hooks, each single-hook phase a straight-line
  // closure: bare 38,849 -> 39,337 B, idempotency 43,682 -> 44,163, effect-ledger 40,881 -> 41,350, sse
  // 39,701 -> 40,189, mcp 39,111 -> 39,589, valibot 39,836 -> 40,313, typebox-t 67,692 -> 68,128,
  // typebox-form 72,656 -> 73,081 (Bun 1.4.4). Only the bare and idempotency caps are crossed, by one
  // 0.1 KiB step each.
  // The several-hook stages loop over synchronous hooks, each route holds its own copy of the hook
  // arrays, and a thrown answer whose body cannot render ends as a 500: bare 39,337 -> 39,400 B,
  // idempotency 44,163 -> 44,244, effect-ledger 41,350 -> 41,428, sse 40,189 -> 40,266, mcp 39,589 ->
  // 39,667, valibot 40,313 -> 40,391, typebox-t 68,128 -> 68,212 (Bun 1.4.4). The six caps below the
  // bare row take the next 0.1 KiB step.
  // The fused stage chain built once per hook set and shared by the routes that register the same
  // hooks: bare 39,400 -> 39,436 B, idempotency 44,244 -> 44,289, effect-ledger 41,428 -> 41,501, sse
  // 40,266 -> 40,312, mcp 39,667 -> 39,707, valibot 40,391 -> 40,443, typebox-t 68,212 -> 68,311,
  // typebox-form to 73,258 (Bun 1.4.4). The caps crossed take the next 0.1 KiB step.
  // Deno's opt-in Host validation lives in shared core measured by this Bun build; 40,142 B needs
  // the next 0.1 KiB cap.
  // Composite ordinary-input validation (headers/cookies/params with body/query and lifecycle hooks)
  // adds up to 0.5 KiB gzip across the shared core bundles (Bun 1.4.4); reserve that measured cost.
  // Custom WebSocket topic adapter wiring raises the combined bare budget by one additional 0.1 KiB step.
  // A static bodyless route entry and Bun table eligibility/status fallback measured (Bun 1.4.4):
  // bare 41,059 B, idempotency 45,940, effect-ledger 43,078, sse 41,938, mcp 41,326, valibot
  // 42,049, typebox-t 70,471, typebox-form 75,480. Only these eight ceilings advance to the next step.
  // Fused raw Responses skip normalization and request lookup when no response controls need them;
  // the added branch crosses six shared-core ceilings, each by less than 0.1 KiB gzip (Bun 1.4.4).
  // Native query-schema GET search handoff keeps Bun's fast lane on the same fragment-free query
  // substring as the portable router. On Bun 1.4.4 it measures 41,201 B bare, 43,224 B effect-ledger,
  // 42,203 B valibot, 70,603 B typebox-t and 75,608 B typebox-form; each crossed ceiling advances by
  // one 0.1 KiB step.
  // `listen()` handle disposal and the shutdown a disposed handle waits for: bare 41,276 B (Bun 1.4.4).
  // The cross-site form refusal for unsafe routes without a body schema (runMatched and the Bun table's
  // direct lane): bare 41,276 -> 41,447 B, idempotency 46,096 -> 46,287, effect-ledger 43,295 -> 43,446,
  // mcp 41,545 -> 41,703, sse 42,153 -> 42,316, valibot 42,280 -> 42,434, typebox-t 70,670 -> 70,828,
  // typebox-form 75,672 -> 75,852 (Bun 1.4.4). Each cap crossed takes the next 0.1 KiB step.
  // Origins `cors()` and `csrf()` name joining `formOrigins`, and the refusal of an unsafe request with no
  // content type: bare 41,447 -> 41,518 B, idempotency 46,287 -> 46,360, effect-ledger 43,446 -> 43,520,
  // mcp 41,703 -> 41,773, sse 42,316 -> 42,393, valibot 42,434 -> 42,509, typebox-t 70,828 -> 70,913,
  // typebox-form 75,852 -> 75,929 (Bun 1.4.4). The four caps crossed take the next 0.1 KiB step.
  // Telling a browser-managed `Authorization` scheme from a script-set one in that refusal: idempotency
  // 46,360 -> 46,403 B, effect-ledger 43,520 -> 43,565, mcp 41,773 -> 41,818, sse 42,393 -> 42,437.
  // A mounted app routing a request no `Request` can be rebuilt from on the target its parent resolved
  // (Deno): bare 41,557 -> 41,586 B, typebox-t 70,958 -> 70,978, typebox-form 75,979 -> 75,985
  // (Bun 1.4.4). The three caps crossed take the next 0.1 KiB step.
  // `c.json()` keeping its text under a response body hook: bare 41,587 -> 41,650 B, idempotency
  // 46,432 -> 46,512, effect-ledger 43,603 -> 43,678, mcp 41,860 -> 41,916, sse 42,454 -> 42,522,
  // typebox-t 70,984 -> 71,076 (Bun 1.4.4). The five caps crossed take the next 0.1 KiB step.
  // A returned value rendered through a body hook's fast path as one Response (the builder ships with
  // the response observer, the call site with core): bare 41,650 -> 41,872 B, idempotency 46,512 ->
  // 46,735, effect-ledger 43,678 -> 43,901, sse 42,522 -> 42,742, mcp 41,916 -> 42,141, valibot ->
  // 42,900, typebox-t 71,076 -> 71,306, typebox-form -> 76,297 (Bun 1.4.4). Each cap crossed takes the
  // next 0.1 KiB step.
  // The same path switched off for an app with the idempotency plugin, whose stored reply must stay
  // the identity one: bare 41,872 -> 41,921 B, effect-ledger -> 43,957, mcp -> 42,201, valibot ->
  // 42,950 (Bun 1.4.4); the four caps crossed take the next 0.1 KiB step.
  // The hook pass starting after the render-time body hook on a response it rendered: bare 41,921 ->
  // 42,009 B, idempotency 46,766 -> 46,854, sse -> 42,886, valibot 42,950 -> 43,026, typebox-t ->
  // 71,467, typebox-form -> 76,422 (Bun 1.4.4).
  // Reporting a failed render-time body hook once: idempotency -> 46,925 B, effect-ledger -> 44,106,
  // sse -> 42,954, mcp -> 42,352, typebox-t -> 71,541 (Bun 1.4.4).
  // The shared logging policy with env-denial fallback measures 42,102 B (Bun 1.4.4).
  // The default logger scans common secret formats within a length limit, and form-write checks
  // read Fetch Metadata. The affected server rows use the next 0.1 KiB step above their measured
  // size on Bun 1.4.4 (42,513 B bare; 47,353 B idempotency).
  // Sharing the local deadline with request hooks grows the server rows (bare about 42.2 KiB, Bun
  // 1.4.5). Affected caps round up to the next 0.1 KiB.
  // Keeping request replacement chains acyclic crosses five feature caps by 8 to 50 B gzip
  // (Bun 1.4.4). Each crossed cap moves up one 0.1 KiB step.
  // The two-pass request-target check with the routing changes: bare 43,329 B (Bun 1.4.5).
  // Boot-compiled context decorations and the closure-free `around` dispatch (Bun 1.4.4, CI): bare 43,566 B,
  // effect-ledger 45,426 B, mcp 43,788 B, sse 44,396 B, valibot 44,538 B, typebox-t 72,902 B, typebox-form
  // 77,893 B. Each cap takes the next 0.1 KiB step.
  // The router's compressed prefix tree beside its match cache (Bun 1.5.0): bare 43,936 B,
  // idempotency 48,577, effect-ledger 45,814, sse 44,767, mcp 44,178, valibot 44,922, typebox-t
  // 74,550, typebox-form 79,521, web-client 29,163. Each takes the next 0.1 KiB step.
  // An empty path reaching a root wildcard beside `/`: valibot 44,985 B, typebox-form 79,581,
  // web-client 29,220.
  // Method-override rejection with its fixed-reply exemption (Bun 1.5.0): bare 44,395 B, idempotency
  // 49,052, effect-ledger 46,229, sse 45,220, mcp 44,630, valibot 45,340, typebox-t 74,982.
  // Response hooks and route-less merges in the same check (Bun 1.5.0): effect-ledger 46,295 B, mcp
  // 44,662, valibot 45,380, typebox-form 79,982, each the next 0.1 KiB step.
  // The declared static headers copied once on Bun (Bun 1.5.0): bare 44,504 B, idempotency 49,159,
  // sse 45,337, valibot 45,478, typebox-t 75,105, each the next 0.1 KiB step.
  // Static lookup by comparison on the router and query keys reused in place, on every row: bare
  // 44,802 B, idempotency 49,463, effect-ledger 46,667, sse 45,654, mcp 45,041, valibot 45,809,
  // typebox-t 75,402, typebox-form 80,276, web-client 29,450 (Bun 1.5.0).
  "nifra-bare": 43.8,
  // Owned request-body cancellation and the gate's error boundary: 40,086 -> 40,337 B (Bun 1.4.3).
  // Resident-text single-use guard: measured 40,868 / 36,694 / 37,287 B for idempotency / MCP / SSE.
  // Add 0.05 KiB only to the three caps the security fix crosses.
  // Hook-handed responses held single-use (onResponse replacement, onRequest answer): idempotency
  // 41,108 -> 41,198 B, effect-ledger 38,706 -> 38,789, sse 37,535 -> 37,615, mcp 36,934 -> 37,035,
  // valibot 37,697 -> 37,782 (Bun 1.4.3).
  // A Host sent twice refused on Bun: idempotency 41,752 -> 41,794 B, bare 37,308 -> 37,349,
  // typebox-form 68,149 -> 68,189 (Bun 1.4.3); only the idempotency cap is crossed.
  // Request locals carried across the kernel's request copies (mount strip, target resolution, the
  // transport and idempotency lanes): bare 38,453 -> 38,495 B, idempotency 42,850 -> 42,915, sse
  // 39,315 -> 39,370, typebox-t 65,416 -> 65,496, typebox-form 70,396 -> 70,452 (Bun 1.4.4). Only
  // the four caps crossed take the next 0.1 KiB step.
  // Core's shared canonical JSON, which refuses a value JSON cannot carry instead of hashing it as
  // something else: idempotency 42,874 -> 42,982 B (Bun 1.4.4); only the idempotency cap is crossed.
  // A fingerprint keeps the written text of a JSON number a double would round, behind a sampled scan
  // 3-7x cheaper than a regex over the body: idempotency 42,982 -> 43,223 B (Bun 1.4.4); only the
  // idempotency cap is crossed, by three 0.1 KiB steps.
  // A route's context carries its response contract, so a contracted `c.json` reply is written once
  // for its bytes and its check: bare 38,502 -> 38,543 B, idempotency 43,293 -> 43,328, mcp 38,773 ->
  // 38,816, valibot 39,475 -> 39,512 (Bun 1.4.4). The two caps crossed take the next 0.1 KiB step.
  // A request's t.date() strings handed on as Dates by a schema-directed decoder, and date-time and
  // date checked against the calendar: typebox-t 65,496 -> 67,312 B, typebox-form 70,452 -> 72,277
  // (Bun 1.4.4). Each cap takes the next 0.1 KiB step.
  // Checking Object.prototype-named schema keys through an own-only view adds about 0.3 KiB to the
  // TypeBox validator, based on the measured typebox-t delta on its original Bun 1.4.4 capture.
  // The bounded JSON output preflight is reachable from the typebox lane: typebox-t 67,312 -> 69,159 B
  // (Bun 1.4.4), crossing the next 0.1 KiB cap.
  // Opt-in `normalizeTarget`: idempotency 45,061 B, mcp 40,466 B, sse 41,065 B (Bun 1.4.4).
  // The same `listen()` disposal: idempotency 46,096 B (Bun 1.4.4).
  // A synchronous body continuation that throws rejects the lane's promise: idempotency 47,113 B.
  // Merging a derive result by key on Bun (Bun 1.5.0): idempotency 48,234 B, valibot 44,558 B,
  // typebox-t 74,157 B and typebox-form 79,094 B; each takes the next 0.1 KiB step.
  "nifra-idempotency": 48.4,
  // The router's dynamic-match admission window: effect-ledger 44,167 B, mcp 42,403 B, sse 43,010 B and
  // typebox-t 71,587 B (Bun 1.4.4), each the next 0.1 KiB step. Interleaved hot dynamic paths: 10 -> 33 M finds/s.
  // Linear-time JWT redaction pattern: effect-ledger 44,546 B (Bun 1.4.4), 2 B over the 43.5 cap.
  "nifra-effect-ledger": 45.6,
  // The same `listen()` disposal crossed the mcp and sse caps (41,496 B and 42,097 B on the first cut,
  // Bun 1.4.4). Each takes the next 0.1 KiB step.
  // Logging an Error's name and message through the sensitive-key rules (Bun 1.4.4): mcp 42,814 B.
  // Portable middleware on edge (request scope shared with capped copies, hook ordering in kit):
  // mcp 43,845 B and typebox-t 74,265 B (Bun 1.5.0), each the next 0.1 KiB step.
  // The router tree together with the edge middleware moves (Bun 1.5.0): bare 44,081 B,
  // idempotency 48,707 B, effect-ledger 45,942 B, sse 44,897 B, mcp 44,325 B, typebox-t 74,682 B.
  // A source that reports it saw no method-override header skips the lookups: mcp 44,759 B
  // (Bun 1.5.0), 11 B over the 43.7 cap.
  "nifra-mcp": 44.0,
  // The kernel's idempotency gate dispatch: 36,758 -> 36,764 B, over a 3.6 B margin (Bun 1.4.3).
  // Logging an Error's name and message through the sensitive-key rules (Bun 1.4.4): sse 43,428 B.
  "nifra-sse": 44.6,
  // Suppressing custom error names in production brings this row to 43,113 B (Bun 1.4.4).
  // Spelling out the request-target path characters: valibot 44,340 B (Bun 1.4.5).
  "nifra-valibot": 44.8,
  // Merged ordinary-input and own-only TypeBox validation: 69,894 B measured for typebox-t (Bun 1.4.4).
  // The WebSocket topic adapter adds 0.3 KiB to the TypeBox body-schema variant.
  // The same `listen()` disposal: typebox-t 70,670 B (Bun 1.4.4).
  // Logging an Error's name and message through the sensitive-key rules (Bun 1.4.4): typebox-t 71,993 B.
  // Closure checks for runtimes that cannot run generated code at speed: typebox-t 73,735 B (Bun 1.5.0).
  "nifra-typebox-t": 73.7,
  // t.integer() bounded to the safe-integer range: typebox-form 68,734 -> 68,765 B (Bun 1.4.4).
  // A derive result that cannot be merged answered through the fused lanes' error path, and a JSON
  // body continuation run outside the parse guard: typebox-form 73,082 -> 73,119 B (Bun 1.4.4); only
  // this cap is crossed. A GET/HEAD native slot skipping the framing mark: typebox-form 74,037 B.
  // Merged ordinary-input and own-only validation measured 74,897 B for TypeBox-form (Bun 1.4.4).
  // The WebSocket topic adapter adds 0.3 KiB to the TypeBox-form variant.
  // The same closure checks: typebox-form 78,670 B (Bun 1.5.0).
  "nifra-typebox-form": 78.4,
  "nifra-agent-review": 5.2,
  // An intercept boundary keeps the page and its target apart (reloads, cache, actions, form owner,
  // closeBoundary): 16,559 -> 17,437 B; a revalidation's terminal status renders its status route:
  // 17,437 -> 17,540 B; numbered fragment entries, closeBoundary on /client and status-page
  // re-matching: 17,540 -> 17,718 B (Bun 1.4.3). Queries refetching on live keys and
  // QueryClient.clear(): 17,769 -> 18,212 B; every browser client held weakly from creation, so a
  // viewer switch also clears one made before the live client loaded: 18,212 -> 18,265 B (Bun 1.4.3).
  // Partial prerendering's prefetch marker and its leave hook on navigation: 18,265 -> 18,368 B.
  // A reload asks for the fill of each hole host on screen, a server component's included, and the
  // leave hook runs only for a navigation that loads: 18,368 -> 18,436 B (Bun 1.4.3).
  // A revalidation keeps the identity of what it did not change (the sharing walk, and the same
  // response text reusing the page unparsed, sampled row-ID indexing and the non-tree fallback):
  // 18,436 -> 19,387 B; parsed JSON skipping the symbol-key check: 19,431 B (Bun 1.4.4).
  // `identityChanged()`, which drops kept pages on a token sign-in or sign-out in every tab:
  // 19,431 -> 19,550 B (Bun 1.4.4). Each old row pairing with at most one new one, so duplicate IDs
  // never share an object, tracked in an index array (a Set was 69 B smaller but slowed a reordered
  // 1,000-row list 8-11%, against 3-4%): 19,648 B (Bun 1.4.4). A warmed prefetch is dropped when
  // the visitor's identity changes and when an action revalidates its path: 19,648 -> 19,844 B
  // (Bun 1.4.4). A navigation loads before its view transition, which holds only the page swap and
  // skips its animation when no frame comes: 19,844 -> 19,961 B (Bun 1.4.4). `notFound`, `gone` and
  // `statusPage`, which this row's whole-namespace import keeps and a named import tree-shakes:
  // 19,961 -> 20,178 B (Bun 1.4.4). A `bigint` in the plain transport codec as its decimal string:
  // 20,178 -> 20,228 B (Bun 1.4.4). Query clients and fetchers drop what they hold on
  // `identityChanged()` and on a new identity epoch cookie, read once per synchronous run because a
  // `document.cookie` read costs about 2.4 us in Chromium: 20,228 -> 20,519 B (Bun 1.4.4). Handles
  // and fetchers a page kept check the epoch on every read, and the page on screen reloads when the
  // visitor changes, a navigation in flight starting again: 20,519 -> 20,791 B (Bun 1.4.4). A plain
  // `Date` in the plain transport codec written ahead of the serializer: 20,791 -> 21,157 B, each getter
  // there read once: 21,218 B (Bun 1.4.4). A query fetch or fetcher load a visitor change catches loading
  // again inside the call, a rotating epoch costing bounded loads, and `documentLoad` when a load over the
  // previous visitor's page fails: 21,218 -> 21,579 B (Bun 1.4.4). That codec's Date copy taking only
  // what the engine tags a plain object, and lists: 21,579 -> 21,668 B (Bun 1.4.4). A route data request's
  // headers built by one function the live client shares: 21,699 -> 21,712 B (Bun 1.4.4). A mutation
  // that an identity change cancels in every tab, handing its function and callbacks an abort signal,
  // and `dehydrate` taking a filter: 21,712 -> 22,087 B (Bun 1.4.4). `href` and `rawHref`, a route pattern
  // filled with encoded params and a path checked as same-origin: 22,114 -> 23,476 B (Bun 1.4.4).
  // Route slots add 4,177 B gzip to the 23,476 B href/rawHref baseline (Bun 1.4.4).
  // Identity-cached query hashes, first-component invalidation indexes and amortized cache-cap
  // sweeps measured 28,019 B gzip on Bun 1.4.4. Bounding imperative writes and clearing retained
  // handles across visitor changes brings the measured bundle to 28,195 B gzip. The router's
  // dynamic-match admission window reaches the client router: 28,244 B on CI (Bun 1.4.4).
  // `href` and `rawHref` refusing data with a log and an inert link instead of a throw, a refusal
  // reporter, a log written once per message, `isInertHref`, and `navigate` and the click handler
  // ignoring the inert link, modified and middle clicks included: 28,244 -> 28,531 B (Bun 1.4.4).
  // Concurrent route imports and data GETs plus joining an in-flight prefetch:
  // 28,531 -> 28,620 B gzip on Bun 1.4.5.
  // A prefetch join that waits for its request, and skips routes whose prefetch is unusable:
  // 28,620 -> 28,656 B gzip on Bun 1.4.5.
  // A second request beside a prefetch that has not answered in 3 s, so a hung one cannot hold a
  // click: 28,656 -> 28,759 B gzip on Bun 1.4.5.
  // `memoizeSearchSchema` on the browser entry, so a route module can wrap a shared schema:
  // 28,759 -> 28,784 B gzip on Bun 1.4.5.
  // A 30 s deadline on each prefetch, a second wait when the hedged request fails, and a superseded
  // load leaving the prefetch alone: 28,784 -> 28,838 B gzip on Bun 1.4.5.
  // A prefetch dropped before it answered no longer marks its route unjoinable: 28,838 -> 28,847 B.
  // Separating `route-slot-host` keeps `route-slot-runtime` lazy on adapter mounts while adding
  // the cross-realm refresh atom to this all-exports row: 28,847 -> 28,887 B (Bun 1.4.5).
  // The refresh atom became a set, so a second module copy keeps its reloads: 28,887 -> 28,914 B.
  // Routing `@nifrajs/core/router` through `packages/web/tsconfig.json` paths eliminates the
  // duplicate `core/src/router/pattern.ts` + `core/dist/router/pattern.js` copy in browser builds:
  // 28,847 -> 28,614 B gzip on its own, and 28,914 -> 28,693 B with the two changes above
  // (Bun 1.4.5).
  // Fetchers showing one path share its refresh read: 28,693 -> 28,921 B gzip (Bun 1.4.5).
  // Direct conditional property assignments replacing object-spread ternaries in router/query/boundary:
  // 28,921 -> 28,999 B gzip on Bun 1.4.4.
  // `head.constantScript` concatenates in the client's shared `mergeHeads`: 28,999 -> 29,040 B gzip
  // on Linux CI (Bun 1.4.4 and 1.4.5 agree; macOS measures 11 B less).
  // A query handle kept past eviction drops the earlier visitor's data, reloads for changes that follow
  // each other are counted in rounds, and a mutation reads as idle after a change: 29,341 B (Bun 1.5.0).
  "nifra-web-client": 28.8,
  "nifra-i18n": 4.3,
}

async function edgeSize(target: "edge") {
  const entry = kitEntries(join(root, "packages", target))(".")
  const build = await Bun.build({ entrypoints: [entry], target: "browser", minify: true })
  if (!build.success || !build.outputs.length) throw new Error(`Missing ${target} browser bundle`)
  const raw = Buffer.concat(
    await Promise.all(build.outputs.map(async (file) => Buffer.from(await file.arrayBuffer()))),
  )
  const bytes = gzipSync(raw, { level: 9 }).byteLength
  console.log(`${target} entry: ${raw.length} bytes, ${bytes} bytes gzip`)
  const source = `import { server } from ${JSON.stringify(entry)}
const body = { "~standard": { version: 1, vendor: "bench", validate: (value: unknown) => ({ value }) } } as const
export default server().get("/", () => ({ hello: "world" })).post("/users", { body }, c => c.body)`
  const row = await measure(`${target}-body`, source, {
    target: "browser",
    attribution: ATTRIBUTION,
  })
  if (!row) throw new Error(`Missing ${target} body row`)
  table("Edge JSON and body (target: browser)", [row])
  if (ATTRIBUTION) attributionTable([row])
  if (bytes > 10_790 || row.gz > 10_790)
    throw new Error(`Edge exceeds 10790 bytes gzip: entry ${bytes}, body ${row.gz}`)
}

const main = async (): Promise<void> => {
  if (selected === "edge") return edgeSize(selected)
  if (process.argv.includes("--bare-bytes")) {
    if (CHECK || ATTRIBUTION) throw Error("--bare-bytes runs independently of the full size gate")
    const bare = await measure("nifra-bare", NIFRA_FEATURES["nifra-bare"]!, { target: "bun" })
    if (!bare) throw new Error("Missing bare server bundle")
    console.log(JSON.stringify({ minified: bare.min, gzip: bare.gz }))
    return
  }
  console.log(`\nBundle size - Bun.build({ minify: true }) + gzip  (Bun ${Bun.version})`)
  console.log("Deterministic: identical app shape per row, same minifier. Lower is better.")

  if (ATTRIBUTION) {
    const rows: Size[] = []
    for (const [label, source] of Object.entries(ATTRIBUTION_ROWS)) {
      const measured = await measure(label, source, { target: "bun", attribution: true })
      if (measured) rows.push(measured)
    }
    const missing = Object.keys(ATTRIBUTION_ROWS).filter(
      (label) => !rows.some((row) => row.label === label),
    )
    if (missing.length > 0) {
      throw new Error(`Bundle attribution measured fewer rows than declared: ${missing.join(", ")}`)
    }
    attributionTable(rows)
    return
  }

  const server: Size[] = []
  for (const [label, source] of Object.entries(SERVER)) {
    const s = await measure(label, source, { target: "bun" })
    if (s) server.push(s)
  }
  table("Server bundle - minimal 2-route JSON app (target: bun)", server, "bun-raw")

  const features: Size[] = []
  for (const [label, source] of Object.entries(NIFRA_FEATURES)) {
    const measured = await measure(label, source, {
      target: BROWSER_FEATURES.has(label) ? "browser" : "bun",
    })
    if (measured) features.push(measured)
  }
  table("Nifra feature matrix - marginal runtime reachability", features, "nifra-bare")

  // Reconcile what was MEASURED against what was DECLARED, before comparing budgets.
  //
  // `measure` returns null on an unresolvable import or a failed build - it logs to stderr and the
  // caller drops the row - and the budget loop below only walks rows that survived. So the events this
  // gate exists to catch were the ones that silenced it: rename or remove a `@nifrajs/core/*` subpath
  // and its row stops building, disappears, and takes its budget with it. Every remaining row passes,
  // the step exits 0, and CI reports a green bundle-size gate having measured nothing at all.
  const dropped = [
    ...Object.keys(SERVER)
      .filter((label) => !server.some((row) => row.label === label))
      .map((label) => `server row "${label}" did not build (see the ✗ line above)`),
    ...Object.keys(NIFRA_FEATURES)
      .filter((label) => !features.some((row) => row.label === label))
      .map((label) => `feature row "${label}" did not build (see the ✗ line above)`),
  ]
  if (dropped.length > 0) {
    throw new Error(
      `Bundle size gate measured fewer rows than it declares:\n  ${dropped.join("\n  ")}\n` +
        "  A row that cannot build is not a pass - it is the gate losing its subject.",
    )
  }

  // The budgets and the feature matrix have to name the same set. A feature with no budget is
  // unguarded (the loop below skips it); a budget with no feature is a rename nobody finished.
  const budgeted = new Set(Object.keys(FEATURE_GZIP_BUDGET_KB))
  const measured = new Set(features.map((row) => row.label))
  const drift = [
    ...[...measured]
      .filter((l) => !budgeted.has(l))
      .map((l) => `feature "${l}" has no gzip budget`),
    ...[...budgeted].filter((l) => !measured.has(l)).map((l) => `budget "${l}" has no feature row`),
  ]
  if (drift.length > 0) {
    throw new Error(`Bundle size budgets drifted from the feature matrix:\n  ${drift.join("\n  ")}`)
  }

  if (process.argv.includes("--feature-bytes")) {
    if (!CHECK) throw Error("--feature-bytes requires --check")
    console.log(JSON.stringify(features))
  }

  const budgetFailures = features.flatMap((row) => {
    const budgetKb = FEATURE_GZIP_BUDGET_KB[row.label]
    if (budgetKb === undefined || row.gz <= budgetKb * 1024) return []
    return [
      `${row.label}: ${kb(row.gz)} (${row.gz} B) exceeds ${budgetKb.toFixed(1)} KB gzip budget`,
    ]
  })
  if (budgetFailures.length > 0) {
    throw new Error(`Bundle size budget failed:\n  ${budgetFailures.join("\n  ")}`)
  }

  console.log("\nRows are each framework's own bundled code (tree-shaken) on top of the runtime's")
  console.log("native HTTP - what ships in your server artifact, not the package install size.")

  // Push the gzipped numbers to the website's single source of truth (site-bench.ts's doc says
  // bench:size owns the `bundle` slice - bun-raw is a floor, not a framework row, so it's skipped).
  const SITE_LABELS: Record<string, string> = { nifra: "Nifra", hono: "Hono", elysia: "Elysia" }
  const { httpFrameworkVersion, writeSiteBench } = await import("../site-bench.ts")
  const bundle = server
    .filter((s) => s.label in SITE_LABELS)
    .map((s) => ({
      name: SITE_LABELS[s.label] as string,
      version: httpFrameworkVersion(s.label),
      kb: Math.round((s.gz / 1024) * 10) / 10,
      ...(s.label === "nifra" ? { you: true as const } : {}),
    }))
    .sort((a, b) => a.kb - b.kb)
  if (selected === "core" && !CHECK && bundle.length === Object.keys(SITE_LABELS).length) {
    await writeSiteBench({ bundle })
  } else if (bundle.length !== Object.keys(SITE_LABELS).length) {
    console.error("  ! site bundle slice NOT updated - a framework row failed to build")
  }
}

await main().finally(() => rmSync(tmp, { recursive: true, force: true }))
