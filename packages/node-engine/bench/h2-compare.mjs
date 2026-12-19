// Rotated, serial HTTP/2 vs HTTP/1.1 comparison under h2load on Linux/macOS.
// usage: node h2-compare.mjs   (configuration is env: ROUNDS, DURATION, CLIENTS, MAX_STREAMS, TARGETS, OUT)
import { execFileSync, spawn } from "node:child_process"
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const env = process.env
const rounds = Number(env.ROUNDS ?? 5)
const duration = Number(env.DURATION ?? 6)
const clients = Number(env.CLIENTS ?? 64)
const maxStreams = Number(env.MAX_STREAMS ?? 10)
const targets = (
  env.TARGETS ??
    "nifra-engine-h2c,nifra-engine-h2,nifra-engine-h1,nifra-engine2-h2c,nifra-engine2-h2,nifra-engine2-h1,node-http2-h2c,node-http2-h2"
).split(",")
const out = env.OUT ?? "bench-h2-out"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

mkdirSync(out, { recursive: true })

// Generate an ephemeral self-signed cert for TLS ALPN targets.
const certDir = mkdtempSync(join(tmpdir(), "nifra-h2-bench-"))
const certPath = join(certDir, "cert.pem")
const keyPath = join(certDir, "key.pem")
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
    "-keyout",
    keyPath,
    "-out",
    certPath,
  ],
  { stdio: "ignore" },
)

const allowedCpus = () => {
  try {
    const list = /Cpus_allowed_list:\s*(\S+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1]
    if (list === undefined) return []
    return list.split(",").flatMap((part) => {
      const [from, to = from] = part.split("-").map(Number)
      return Array.from({ length: to - from + 1 }, (_, i) => from + i)
    })
  } catch {
    return []
  }
}
const usable = process.platform === "linux" ? allowedCpus() : []
const half = Math.floor(usable.length / 2)
const pin =
  usable.length >= 4
    ? {
        server: usable.slice(0, half).join(","),
        client: usable.slice(half).join(","),
        threads: Math.min(usable.length - half, 16),
      }
    : undefined
// h2load refuses more threads than clients.
const threads = Math.min(clients, pin?.threads ?? 2)
const withPin = (set, cmd, args) =>
  pin === undefined ? [cmd, args] : ["taskset", ["-c", set, cmd, ...args]]

const runH2load = (target, port, secs) => {
  const isTls = target.endsWith("-h2")
  const isH1 = target.endsWith("-h1")
  const scheme = isTls ? "https" : "http"
  const url = `${scheme}://127.0.0.1:${port}/user/7`
  // HTTP/1.1 carries one request per connection, so it needs more to hold as many in flight.
  const connections = isH1 ? clients * maxStreams : clients
  const h2Args = [
    "-t",
    String(threads),
    "-c",
    String(connections),
    "-D",
    String(secs),
    ...(isH1 ? ["--h1"] : ["-m", String(maxStreams)]),
    url,
  ]
  const [cmd, args] = withPin(pin?.client, "h2load", h2Args)
  const text = execFileSync(cmd, args).toString()
  const rps = Number(/finished in [^,]+,\s*([\d.]+)\s+req\/s/.exec(text)?.[1])
  const failed = Number(/(\d+)\s+failed/.exec(text)?.[1] ?? "0")
  const non2xx = Number(
    /status codes:\s*\d+\s+2xx,\s*(\d+)\s+3xx,\s*(\d+)\s+4xx,\s*(\d+)\s+5xx/
      .exec(text)
      ?.slice(1)
      .reduce((a, b) => a + Number(b), 0) ?? 0,
  )
  return { rps, bad: !Number.isFinite(rps) || failed > 0 || non2xx > 0 }
}

// Inline tiny server script launched per round for the selected target.
const serverScript = join(certDir, "h2-server.mjs")
writeFileSync(
  serverScript,
  `import { readFileSync } from "node:fs"
import http2 from "node:http2"
import { pathToFileURL } from "node:url"

const ROOT = process.env.ROOT ?? process.cwd()
const [target, portArg, certPath, keyPath, maxStreamsArg] = process.argv.slice(2)
const port = Number(portArg)
const load = (p) => import(pathToFileURL(p).href)

if (target.startsWith("nifra-engine-") || target.startsWith("nifra-engine2-")) {
  const v2 = target.startsWith("nifra-engine2-")
  const { server } = await load(\`\${ROOT}/packages/core/dist/index.js\`)
  const { serve } = await load(\`\${ROOT}/packages/\${v2 ? "node-engine2" : "node-engine"}/dist/index.js\`)
  const app = server().get("/user/:id", (c) => ({ id: c.params.id }))
  const tls = target.endsWith("-h2")
    ? { cert: readFileSync(certPath, "utf8"), key: readFileSync(keyPath, "utf8") }
    : undefined
  // Raised above the engine default of 128 when MAX_STREAMS asks for more; node:http2 has no cap.
  const http2Opt = target.endsWith("-h1")
    ? false
    : v2
      ? true
      : { maxConcurrentStreams: Math.max(Number(maxStreamsArg), 128) }
  await serve(app, { port, hostname: "127.0.0.1", http2: http2Opt, ...(tls ? { tls } : {}) })
} else if (target === "node-http2-h2c" || target === "node-http2-h2") {
  const handler = (req, res) => {
    const m = /^\\/user\\/([^/?]+)/.exec(req.url ?? "")
    if (m) {
      const body = JSON.stringify({ id: m[1] })
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
      res.end(body)
      return
    }
    res.writeHead(404)
    res.end()
  }
  const srv =
    target === "node-http2-h2"
      ? http2.createSecureServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, handler)
      : http2.createServer(handler)
  await new Promise((resolve) => srv.listen(port, "127.0.0.1", resolve))
} else {
  throw new Error(\`unknown target \${target}\`)
}
console.error("ready", target, port)
`,
)

const results = {}
try {
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[(i + round) % targets.length]
      const port = 6900 + Math.floor(Math.random() * 1000)
      const [cmd, args] = withPin(pin?.server, "node", [
        serverScript,
        target,
        String(port),
        certPath,
        keyPath,
        String(maxStreams),
      ])
      const child = spawn(cmd, args, {
        env: { ...env, NODE_ENV: "production" },
        stdio: ["ignore", "ignore", "inherit"],
      })
      let run
      try {
        await sleep(2000)
        if (child.exitCode !== null)
          throw new Error(`${target} exited with ${child.exitCode} before it served`)
        if (runH2load(target, port, 2).bad)
          throw new Error(`${target}: warm-up got non-2xx or failed requests`)
        run = runH2load(target, port, duration)
        if (run.bad) throw new Error(`${target}: measured run got non-2xx or failed requests`)
      } finally {
        child.kill("SIGTERM")
      }
      await sleep(600)
      results[target] = [...(results[target] ?? []), run]
      console.error(`h2 r${round} ${target} ${Math.round(run.rps)}${run.bad ? " BAD" : ""}`)
    }
  }
} finally {
  rmSync(certDir, { recursive: true, force: true })
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const baseline = (t) =>
  results[t] === undefined ? undefined : median(results[t].map((r) => r.rps))
const nodeH2c = baseline("node-http2-h2c")
const nifraH1 = baseline("nifra-engine-h1")
const nifraV2H1 = baseline("nifra-engine2-h1")
const ratio = (med, base) => (base === undefined ? "-" : (med / base).toFixed(3))

const rows = [
  "| target | median req/s | spread | vs node-http2-h2c | vs nifra-engine-h1 | vs nifra-engine2-h1 | bad |",
  "|---|---:|---:|---:|---:|---:|---:|",
]
for (const [target, runs] of Object.entries(results)) {
  const med = median(runs.map((r) => r.rps))
  const spread = (Math.max(...runs.map((r) => r.rps)) - Math.min(...runs.map((r) => r.rps))) / med
  rows.push(
    `| ${target} | ${Math.round(med)} | ${(100 * spread).toFixed(1)}% | ${ratio(med, nodeH2c)} | ${ratio(med, nifraH1)} | ${ratio(med, nifraV2H1)} | ${runs.filter((r) => r.bad).length} |`,
  )
}
const table = rows.join("\n")
console.log(table)
writeFileSync(
  join(out, "h2-compare.json"),
  JSON.stringify(
    {
      rounds,
      duration,
      clients,
      maxStreams,
      targets,
      pin: pin && { server: pin.server, client: pin.client },
      threads,
      results,
    },
    null,
    2,
  ),
)
writeFileSync(join(out, "h2-compare.md"), `${table}\n`)
if (env.GITHUB_STEP_SUMMARY)
  appendFileSync(env.GITHUB_STEP_SUMMARY, `## HTTP/2 compare (h2load)\n\n${table}\n`)
