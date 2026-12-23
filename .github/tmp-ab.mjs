/** Temporary: nifra's realistic app, headers set per request against declared once, one runner. */
import { spawn } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"

const linux = process.platform === "linux"
const ROUNDS = Number(process.env.ROUNDS ?? 21)
const SECONDS = Number(process.env.SECONDS_PER_ROUND ?? 4)
const AUTH = "Bearer abcdefghijklmnopqrstuvwxyz"
const ORDER = JSON.stringify({ sku: "SKU-1", qty: 2, note: "leave at the door" })
const ROUTES = {
  "GET /api/orders": { framework: "nifra", path: "/api/orders?limit=10" },
  "POST /api/orders": { framework: "nifra", path: "/api/orders", body: ORDER },
}
// "base" is main without the change, checked out beside this tree.
const BASE = process.env.BASE_DIR ?? "../base"
const ARMS = {
  "per request": { mode: "", cwd: BASE },
  "main again": { mode: "", cwd: BASE },
  "with the change": { mode: "", cwd: "." },
}

const pin = (cpus, cmd) => (linux ? ["taskset", "-c", cpus, ...cmd] : cmd)
const headersOf = (route) => ({
  authorization: AUTH,
  cookie: "theme=dark",
  ...(route.body && { "content-type": "application/json" }),
})
const ask = (port, route) =>
  fetch(`http://127.0.0.1:${port}${route.path}`, {
    method: route.body ? "POST" : "GET",
    headers: headersOf(route),
    body: route.body,
  })

async function start(route, arm, port) {
  const [head, ...rest] = pin("0,1", ["bun", "bench/http-realworld/serve.ts", route.framework, String(port)])
  const proc = spawn(head, rest, { stdio: ["ignore", "ignore", "inherit"], cwd: arm.cwd, env: { ...process.env, HEADERS: arm.mode } })
  for (let i = 0; i < 200; i++) {
    try {
      if ((await ask(port, route)).status === 200) return proc
    } catch {}
    await Bun.sleep(50)
  }
  throw new Error("server did not answer")
}
async function stop(proc) {
  const exited = new Promise((resolve) => proc.once("exit", resolve))
  proc.kill("SIGKILL")
  await exited
}
function cpuNs(pid) {
  if (!linux) return Number.NaN
  let total = 0
  for (const task of readdirSync(`/proc/${pid}/task`))
    total += Number(readFileSync(`/proc/${pid}/task/${task}/schedstat`, "utf8").split(" ")[0])
  return total
}
async function load(port, route, seconds) {
  const args = ["oha", "-z", `${seconds}s`, "-c", "50", "--no-tui", "--output-format", "json"]
  for (const [name, value] of Object.entries(headersOf(route))) args.push("-H", `${name}: ${value}`)
  if (route.body) args.push("-m", "POST", "-d", route.body)
  args.push(`http://127.0.0.1:${port}${route.path}`)
  const [head, ...rest] = pin("2,3", args)
  const proc = spawn(head, rest, { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  proc.stdout.on("data", (chunk) => (out += chunk))
  await new Promise((resolve, reject) => {
    proc.once("error", reject)
    proc.once("close", resolve)
  })
  const report = JSON.parse(out)
  const statuses = report.statusCodeDistribution
  const count = Object.values(statuses).reduce((a, b) => a + b, 0)
  if (count === 0 || Object.keys(statuses).some((code) => code !== "200"))
    throw new Error(`bad statuses: ${JSON.stringify(statuses)}`)
  return { rps: report.summary.requestsPerSec, count }
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// Below Linux's ephemeral range, so a listen port never collides with oha's connections.
let port = 20000
const names = Object.keys(ARMS)
for (const [label, route] of Object.entries(ROUTES)) {
  const sent = {}
  for (const name of names) {
    const proc = await start(route, ARMS[name], ++port)
    const res = await ask(port, route)
    sent[name] = JSON.stringify([...res.headers].filter(([k]) => k !== "date" && k !== "x-request-id").sort())
    await stop(proc)
  }
  if (new Set(Object.values(sent)).size !== 1) throw new Error(`headers differ: ${JSON.stringify(sent)}`)
  const samples = Object.fromEntries(names.map((n) => [n, []]))
  for (let round = 0; round < ROUNDS; round++) {
    for (const name of [...names.slice(round % names.length), ...names.slice(0, round % names.length)]) {
      const proc = await start(route, ARMS[name], ++port)
      await load(port, route, 1)
      const before = cpuNs(proc.pid)
      const run = await load(port, route, SECONDS)
      const after = cpuNs(proc.pid)
      await stop(proc)
      samples[name].push({ cpu: (after - before) / run.count, rps: run.rps })
    }
  }
  const base = samples["per request"]
  console.log(`\n| ${label} | CPU ns/request | CPU minus per-request | rounds cheaper | requests/s | against per-request |\n|---|---|---|---|---|---|`)
  for (const name of names) {
    const own = samples[name]
    console.log(
      `| ${name} | ${median(own.map((s) => s.cpu)).toFixed(0)} | ${median(own.map((s, i) => s.cpu - base[i].cpu)).toFixed(0)} | ${own.filter((s, i) => s.cpu < base[i].cpu).length}/${own.length} | ${median(own.map((s) => s.rps)).toFixed(0)} | ${(100 * median(own.map((s, i) => s.rps / base[i].rps))).toFixed(1)}% |`,
    )
  }
}
