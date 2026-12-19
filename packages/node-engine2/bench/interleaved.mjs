import { execFileSync, spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_SCRIPT = path.join(__dirname, "server.mjs")
const POST_LUA = path.join(__dirname, "post.lua")

const CASES = [
  { name: "GET /json", path: "/json", lua: null },
  { name: "GET /users/42?q=hi", path: "/users/42?q=hi", lua: null },
  { name: "POST /echo", path: "/echo", lua: POST_LUA },
  { name: "GET /async", path: "/async", lua: null },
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
  const out = execFileSync("wrk", args, { encoding: "utf8" })
  const rps = Math.round(Number(out.match(/Requests\/sec:\s+([\d.]+)/)?.[1] ?? 0))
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

let v1
let v2
try {
  v1 = await startServer({ BENCH_ENGINE: "v1" })
  v2 = await startServer({ BENCH_ENGINE: "v2" })
  for (const c of CASES) {
    const u1 = `http://127.0.0.1:${v1.port}${c.path}`
    const u2 = `http://127.0.0.1:${v2.port}${c.path}`
    runWrk(u1, 2, c.lua)
    runWrk(u2, 2, c.lua)
    const r1 = []
    const r2 = []
    for (let i = 0; i < 3; i++) {
      if (i % 2 === 0) {
        r1.push(runWrk(u1, 3, c.lua))
        r2.push(runWrk(u2, 3, c.lua))
      } else {
        r2.push(runWrk(u2, 3, c.lua))
        r1.push(runWrk(u1, 3, c.lua))
      }
    }
    r1.sort((a, b) => a.rps - b.rps)
    r2.sort((a, b) => a.rps - b.rps)
    const m1 = r1[1]
    const m2 = r2[1]
    const pct = (((m2.rps - m1.rps) / m1.rps) * 100).toFixed(1)
    console.log(
      `${c.name.padEnd(18)} | v1: ${m1.rps.toLocaleString().padStart(7)} (${m1.p50.padStart(7)} / ${m1.p99.padStart(7)}) | v2: ${m2.rps.toLocaleString().padStart(7)} (${m2.p50.padStart(7)} / ${m2.p99.padStart(7)}) | ${Number(pct) >= 0 ? "+" : ""}${pct}% | err ${m1.errs}/${m2.errs}`,
    )
  }
} finally {
  v1?.child.kill("SIGTERM")
  v2?.child.kill("SIGTERM")
}
