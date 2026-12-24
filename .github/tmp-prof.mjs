// Temporary: where nifra and Elysia spend server CPU on Deno.
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const DENO = ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "--no-check"]
const HZ = Number(execFileSync("getconf", ["CLK_TCK"]))
const ROUNDS = 9
const APPS = {
  "deno-raw": (flags, port) => [...DENO, ...flags, "bench/http/serve-deno.ts", "deno-raw", port],
  nifra: (flags, port) => [...DENO, ...flags, "bench/http/serve-deno.ts", "nifra", port],
  elysia: (flags, port) => [...DENO, ...flags, "bench/.elysia-aot/http-deno/main.js", port],
}
const LOADS = {
  "GET /": ["/", []],
  "GET /users/:id": ["/users/123", []],
  "GET /search": ["/search?q=ada&limit=10", []],
  "POST /users": [
    "/users",
    ["-m", "POST", "-d", '{"name":"ada","age":36}', "-T", "application/json"],
  ],
}

execFileSync("bun", ["bench/elysia/build.ts", "http", "deno"], { stdio: "inherit" })

async function start(app, port, flags = []) {
  const argv = ["-c", "0,2", ...APPS[app](flags, String(port))]
  const proc = spawn("taskset", argv, { stdio: ["ignore", "ignore", "ignore"] })
  for (let i = 0; i < 200; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`)
      await res.text()
      if (res.ok) return proc
    } catch {}
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`${app} did not start`)
}

function cpuSeconds(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  return (Number(fields[11]) + Number(fields[12])) / HZ
}

function oha(port, load, seconds) {
  const [path, extra] = LOADS[load]
  const out = execFileSync(
    "taskset",
    ["-c", "1,3", "oha", "--no-tui", "--output-format", "json", "-z", `${seconds}s`, "-c", "64",
      ...extra, `http://127.0.0.1:${port}${path}`],
    { maxBuffer: 1 << 26 },
  )
  const json = JSON.parse(out)
  const codes = json.statusCodeDistribution
  if (Object.keys(codes).join() !== "200") throw new Error(`${load}: ${JSON.stringify(codes)}`)
  return { requests: codes["200"], rps: json.summary.requestsPerSec }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]

console.log("## server CPU ns/request (median of 9 rounds)\n")
const names = Object.keys(APPS)
const servers = {}
let port = 4500
for (const name of names) {
  port++
  servers[name] = { port, proc: await start(name, port) }
}
console.log("| load | app | CPU ns/request | req/s |\n| --- | --- | ---: | ---: |")
for (const load of Object.keys(LOADS)) {
  const seen = Object.fromEntries(names.map((n) => [n, { cpu: [], rps: [] }]))
  for (const n of names) oha(servers[n].port, load, 3)
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < names.length; i++) {
      const name = names[(i + round) % names.length]
      const { proc, port } = servers[name]
      const before = cpuSeconds(proc.pid)
      const { requests, rps } = oha(port, load, 3)
      seen[name].cpu.push(((cpuSeconds(proc.pid) - before) / requests) * 1e9)
      seen[name].rps.push(rps)
    }
  }
  for (const n of names)
    console.log(`| ${load} | ${n} | ${median(seen[n].cpu).toFixed(0)} | ${median(seen[n].rps).toFixed(0)} |`)
}
for (const n of names) servers[n].proc.kill()

const perfReport = (file, extra) =>
  spawnSync("perf", ["report", "-i", file, "--stdio", "-g", "none", ...extra], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  }).stdout

const rows = (text, limit) =>
  text.split("\n").filter((l) => l.trim() && !l.startsWith("#")).slice(0, limit).join("\n")

for (const load of ["GET /", "GET /users/:id", "POST /users"]) {
  for (const name of names) {
    port++
    const proc = await start(name, port, ["--v8-flags=--perf-basic-prof,--interpreted-frames-native-stack"])
    oha(port, load, 3)
    const file = `/tmp/perf-${port}.data`
    const perf = spawn("perf", ["record", "-F", "2999", "-g", "-p", String(proc.pid), "-o", file], {
      stdio: ["ignore", "ignore", "inherit"],
    })
    const done = new Promise((r) => perf.on("exit", r))
    await new Promise((r) => setTimeout(r, 500))
    const { requests } = oha(port, load, 10)
    perf.kill("SIGINT")
    await done
    const out = [
      `\n## ${load} ${name} (${requests} requests)`,
      "### self time by library",
      rows(perfReport(file, ["--no-children", "--sort", "dso"]), 8),
      "### self time by symbol",
      rows(perfReport(file, ["--no-children", "--sort", "dso,sym"]), 45),
      "### JS frames including callees",
      rows(
        perfReport(file, ["--children", "--sort", "sym"])
          .split("\n")
          .filter((l) => /JS:|LazyCompile|Function:|Eval:|Script:/.test(l))
          .join("\n"),
        25,
      ),
    ].join("\n")
    console.log(out)
    writeFileSync(`/tmp/report-${port}.txt`, out)
    proc.kill()
  }
}
