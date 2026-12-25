// Linux only. nifra, morojs-engine and apex on the two ranked routes with one server CPU:
// CPU per request by round, syscalls per request, and a perf profile of the server CPU.
// Env: APPS (holds nifra/, moro/, apex/), LOAD (benchmark checkout root), OUT, ADDON, ROUNDS.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const APPS = resolve(process.env.APPS)
const LOAD = resolve(process.env.LOAD)
const OUT = resolve(process.env.OUT ?? "bench-out")
const ADDON = resolve(process.env.ADDON)
const ROUNDS = Number(process.env.ROUNDS ?? 5)
const DURATION = 10
const SERVERS = {
  nifra: { cmd: ["node", "cluster.mjs"], env: { NIFRA_RUST_ENGINE_PATH: ADDON, NODE_APP: "app.mjs" } },
  moro: { cmd: ["node", "cluster.mjs"], env: { NODE_APP: "app.mjs" } },
  apex: { cmd: ["./simple"], env: {} },
}
const ROUTES = [
  { name: "GET /", slug: "root", path: "/", script: "default.lua" },
  { name: "POST /user", slug: "user-post", path: "/user", script: "user_post.lua" },
]
const url = (route) => `http://127.0.0.1:3000${route.path}`
mkdirSync(OUT, { recursive: true })

function output(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"] })
    let text = ""
    child.stdout.on("data", (chunk) => {
      text += chunk
    })
    child.on("error", fail)
    child.on("close", (code) =>
      code === 0 ? done(text) : fail(new Error(`${command} exited ${code}`)),
    )
  })
}
function tree(pid) {
  const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim()
  return [pid, ...(children === "" ? [] : children.split(/\s+/).flatMap((c) => tree(Number(c))))]
}
const cpuTicks = (pids) =>
  pids.reduce((sum, pid) => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    return sum + Number(fields[11]) + Number(fields[12])
  }, 0)
const alive = (pid) =>
  existsSync(`/proc/${pid}`) && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))

async function withServer(target, extra, body) {
  const { cmd, env } = SERVERS[target]
  const child = spawn("taskset", ["-c", "0", ...cmd], {
    cwd: join(APPS, target),
    env: { ...process.env, NODE_ENV: "production", ...env, ...extra },
    stdio: ["ignore", "inherit", "inherit"],
  })
  let pids = [child.pid]
  try {
    const deadline = Date.now() + 20_000
    for (;;) {
      const status = await fetch(url(ROUTES[0]), { headers: { connection: "close" } }).then(
        (r) => r.status,
        () => 0,
      )
      if (status === 200) break
      if (child.exitCode !== null || Date.now() > deadline)
        throw new Error(`${target} did not start`)
      await sleep(100)
    }
    await sleep(1500)
    pids = tree(child.pid)
    return await body(pids)
  } finally {
    child.kill("SIGTERM")
    const deadline = Date.now() + 5000
    while (pids.some(alive) && Date.now() < deadline) await sleep(100)
    for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL")
    await sleep(500)
  }
}

async function wrk(route, seconds) {
  const text = await output("taskset", [
    "-c", "1-3", "wrk", "-t3", "-c64", `-d${seconds}s`,
    "-s", join(LOAD, ".load_scripts", route.script), url(route), LOAD,
  ])
  if (/Non-2xx|Socket errors/.test(text)) throw new Error(`wrk saw errors:\n${text}`)
  return {
    requests: Number(/(\d+) requests in/.exec(text)[1]),
    rps: Number(/Requests\/sec:\s+([\d.]+)/.exec(text)[1]),
  }
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const names = Object.keys(SERVERS)
const samples = []
for (let round = 0; round < ROUNDS; round++) {
  for (const route of ROUTES) {
    for (let i = 0; i < names.length; i++) {
      const target = names[(i + round) % names.length]
      await withServer(target, {}, async (pids) => {
        await wrk(route, 2)
        const before = cpuTicks(pids)
        const result = await wrk(route, DURATION)
        const cpu = ((cpuTicks(pids) - before) * 10_000) / result.requests
        samples.push({ round, route: route.name, target, cpu, ...result })
        console.log(JSON.stringify(samples.at(-1)))
      })
    }
  }
}
writeFileSync(join(OUT, "samples.json"), JSON.stringify(samples, null, 1))
const cpuOf = (target, route) =>
  median(samples.filter((s) => s.target === target && s.route === route).map((s) => s.cpu))

const lines = [
  "Server CPU 0, load CPUs 1-3, 64 connections. Medians.",
  "",
  "| route | target | req/s | CPU us/req |",
  "|---|---|---:|---:|",
]
for (const route of ROUTES)
  for (const target of names) {
    const rows = samples.filter((s) => s.target === target && s.route === route.name)
    lines.push(
      `| ${route.name} | ${target} | ${median(rows.map((r) => r.rps)).toFixed(0)} | ${cpuOf(target, route.name).toFixed(2)} |`,
    )
  }

for (const route of ROUTES) {
  for (const target of names) {
    await withServer(target, {}, async (pids) => {
      await wrk(route, 2)
      const file = join(OUT, `strace-${target}-${route.slug}.txt`)
      const strace = spawn("strace", ["-f", "-c", "-o", file, ...pids.flatMap((p) => ["-p", `${p}`])], {
        stdio: ["ignore", "ignore", "inherit"],
      })
      await sleep(1000)
      const { requests } = await wrk(route, 3)
      strace.kill("SIGINT")
      await new Promise((done) => strace.once("exit", done))
      writeFileSync(file, `requests during trace: ${requests}\n${readFileSync(file, "utf8")}`)
    })
  }
}

// Self time on the server CPU, grouped by shared object and scaled to us per request.
const group = (dso) => {
  if (dso === "[kernel.kallsyms]" || /^\[(?!JIT)[a-z_0-9]+\]$/.test(dso)) return "kernel"
  if (/nifra|moro|simple/.test(dso)) return "engine native"
  if (/^perf-\d+\.map|JIT|jitted/.test(dso)) return "JIT'd JS"
  if (dso === "node") return "node/V8/libuv"
  if (/libc|libm|libstdc|libgcc|ld-linux/.test(dso)) return "libc and friends"
  if (dso === "[vdso]") return "vdso"
  return "other"
}
const breakdown = []
for (const route of ROUTES) {
  for (const target of names) {
    const stem = join(OUT, `perf-${target}-${route.slug}`)
    const env = target === "apex" ? {} : { NODE_OPTIONS: "--perf-basic-prof --interpreted-frames-native-stack" }
    await withServer(target, env, async () => {
      await wrk(route, 2)
      const load = wrk(route, 24)
      await sleep(2000)
      execFileSync("sudo", ["perf", "record", "-e", "cpu-clock", "-F", "9999", "-g", "-C", "0",
        "-o", `${stem}.data`, "--", "sleep", "20"], { stdio: "inherit" })
      await load
      execFileSync("sudo", ["chmod", "a+r", `${stem}.data`])
      const report = (args) => execFileSync("sudo", ["perf", "report", "-f", "-i", `${stem}.data`, ...args],
        { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] })
      writeFileSync(`${stem}-self.txt`,
        report(["--no-children", "-g", "none", "--percent-limit", "0.1", "--sort", "dso,sym"]))
      writeFileSync(`${stem}-children.txt`,
        report(["--children", "-g", "none", "--percent-limit", "1", "--sort", "dso,sym"]))
      const sums = {}
      for (const line of report(["--no-children", "-g", "none", "--sort", "comm,dso"]).split("\n")) {
        const match = /^\s*([\d.]+)%\s+(\S+)\s+(.+?)\s*$/.exec(line)
        if (match === null) continue
        const key = match[2] === "swapper" ? "idle" : group(match[3])
        sums[key] = (sums[key] ?? 0) + Number(match[1])
      }
      breakdown.push({ route: route.name, target, sums })
    })
  }
}
writeFileSync(join(OUT, "breakdown.json"), JSON.stringify(breakdown, null, 1))
for (const route of ROUTES) {
  const rows = breakdown.filter((b) => b.route === route.name)
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.sums)))].filter((k) => k !== "idle")
  lines.push("", `${route.name}: us CPU per request by component (perf self time x measured CPU)`, "",
    `| component | ${names.join(" | ")} |`, `|---|${names.map(() => "---:").join("|")}|`)
  for (const key of keys) {
    const cell = (target) => {
      const sums = rows.find((r) => r.target === target).sums
      const busy = Object.entries(sums).reduce((s, [k, v]) => (k === "idle" ? s : s + v), 0)
      return (((sums[key] ?? 0) / busy) * cpuOf(target, route.name)).toFixed(2)
    }
    lines.push(`| ${key} | ${names.map(cell).join(" | ")} |`)
  }
}
writeFileSync(join(OUT, "summary.md"), `${lines.join("\n")}\n`)
console.log(lines.join("\n"))
