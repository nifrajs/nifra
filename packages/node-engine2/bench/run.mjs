import { execFileSync, spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_SCRIPT = path.join(__dirname, "server.mjs")
const POST_LUA = path.join(__dirname, "post.lua")

const TARGETS = [
  { name: "@nifrajs/node", env: { BENCH_ENGINE: "node" } },
  { name: "node-engine (v1)", env: { BENCH_ENGINE: "v1" } },
  { name: "node-engine2 (v2)", env: { BENCH_ENGINE: "v2" } },
]

const CASES = [
  { name: "GET /json (sync)", path: "/json", lua: null },
  { name: "GET /users/42?q=hi (param+query)", path: "/users/42?q=hi", lua: null },
  { name: "POST /echo (JSON+schema)", path: "/echo", lua: POST_LUA },
  { name: "GET /async (Promise)", path: "/async", lua: null },
]

function startServer(extraEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_SCRIPT], {
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => {
      out += d.toString()
      const m = out.match(/READY:(\d+)/)
      if (m) resolve({ child, port: Number(m[1]) })
    })
    child.stderr.on("data", (d) => {
      err += d.toString()
    })
    child.on("exit", (code) => {
      reject(new Error(`Server exited early (${code}): ${err}`))
    })
  })
}

function runWrk(url, durationSec, lua) {
  const args = ["-t4", "-c64", `-d${durationSec}s`, "--latency"]
  if (lua) args.push("-s", lua)
  args.push(url)
  return execFileSync("wrk", args, { encoding: "utf8" })
}

function parseWrk(out) {
  const rps = Number(out.match(/Requests\/sec:\s+([\d.]+)/)?.[1] ?? 0)
  const p50 = out.match(/50%\s+([\d.]+\w+)/)?.[1] ?? "-"
  const p99 = out.match(/99%\s+([\d.]+\w+)/)?.[1] ?? "-"
  const statusErrs = Number(out.match(/Non-2xx or 3xx responses:\s+(\d+)/)?.[1] ?? 0)
  const sockMatch = out.match(
    /Socket errors:\s+connect\s+(\d+),\s+read\s+(\d+),\s+write\s+(\d+),\s+timeout\s+(\d+)/,
  )
  const sockErrs = sockMatch
    ? Number(sockMatch[1]) + Number(sockMatch[2]) + Number(sockMatch[3]) + Number(sockMatch[4])
    : 0
  return { rps, p50, p99, errs: statusErrs + sockErrs }
}

const results = []
for (const target of TARGETS) {
  const { child, port } = await startServer(target.env)
  try {
    for (const c of CASES) {
      const url = `http://127.0.0.1:${port}${c.path}`
      runWrk(url, 2, c.lua) // warmup
      const raw = runWrk(url, 5, c.lua)
      const metrics = parseWrk(raw)
      results.push({ target: target.name, workload: c.name, ...metrics })
      console.log(
        `${target.name.padEnd(18)} | ${c.name.padEnd(32)} | ${Math.round(metrics.rps)
          .toLocaleString()
          .padStart(
            9,
          )} req/s | p50 ${metrics.p50.padStart(7)} | p99 ${metrics.p99.padStart(7)} | err ${metrics.errs}`,
      )
    }
  } finally {
    child.kill("SIGTERM")
    await new Promise((r) => child.once("exit", r))
  }
}
