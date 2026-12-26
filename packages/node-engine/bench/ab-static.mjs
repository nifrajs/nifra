// A/B of two addon builds on one Linux box: server CPU per request and its split by object.
// env: ROOT (built checkout), ADDON_BASE, ADDON_BRANCH, ROUNDS, DURATION, PERF_ROUNDS, OUT
import { execFileSync, spawn } from "node:child_process"
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const env = process.env
const rounds = Number(env.ROUNDS ?? 16)
const duration = Number(env.DURATION ?? 6)
const perfRounds = Number(env.PERF_ROUNDS ?? 10)
const out = env.OUT ?? "bench-out"
const server = join(dirname(fileURLToPath(import.meta.url)), "server.mjs")
const hz = Number(execFileSync("getconf", ["CLK_TCK"]).toString())
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const paths = { "static GET /ping": "/ping", "dynamic GET /user/7": "/user/7" }
// base2 is the base build again: its gap to base is the noise.
const variants = { base: env.ADDON_BASE, branch: env.ADDON_BRANCH, base2: env.ADDON_BASE }

const ticks = (pid) => {
  const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").pop().split(" ")
  return Number(fields[11]) + Number(fields[12])
}
const wrkArgs = (url, secs) => ["-c", "2,3", "wrk", "-t2", "-c64", `-d${secs}s`, url]
const wrk = (url, secs) =>
  new Promise((resolve, reject) => {
    const child = spawn("taskset", wrkArgs(url, secs), { stdio: ["ignore", "pipe", "inherit"] })
    let text = ""
    child.stdout.on("data", (chunk) => (text += chunk))
    child.on("error", reject)
    child.on("close", (code) => (code === 0 ? resolve(text) : reject(new Error(`wrk: ${code}`))))
  })

const withServer = async (addon, path, run) => {
  const child = spawn("taskset", ["-c", "0,1", "node", server, "nifra-engine", "7300"], {
    env: {
      ...env,
      NODE_ENV: "production",
      NIFRA_ENGINE_TRANSPORT: "epoll",
      NIFRA_RUST_ENGINE_PATH: addon,
    },
    stdio: ["ignore", "ignore", "inherit"],
  })
  try {
    await sleep(1500)
    const url = `http://127.0.0.1:7300${path}`
    if (child.exitCode !== null || !(await fetch(url)).ok) throw new Error(`no server for ${addon}`)
    await wrk(url, 2)
    return await run(child.pid, url)
  } finally {
    child.kill("SIGTERM")
    await sleep(500)
  }
}

const measure = async (pid, url) => {
  const before = ticks(pid)
  const text = await wrk(url, duration)
  const cpu = (ticks(pid) - before) / hz
  if (/Non-2xx|Socket errors/.test(text)) return { bad: true }
  const total = Number(/(\d+) requests in/.exec(text)[1])
  const rps = Number(/Requests\/sec:\s+([\d.]+)/.exec(text)[1])
  return { bad: false, rps, us: (cpu * 1e6) / total, cores: cpu / duration }
}

const profile = async (pid, url) => {
  const data = join(out, "perf.data")
  const load = wrk(url, 7)
  await sleep(2000)
  execFileSync(
    "perf",
    ["record", "-e", "cpu-clock", "-F", "8000", "-o", data, "-p", String(pid), "--", "sleep", "4"],
    { stdio: "ignore" },
  )
  await load
  const report = execFileSync("perf", ["report", "-i", data, "--sort", "dso"], {
    stdio: ["ignore", "pipe", "ignore"],
  }).toString()
  const share = { addon: 0, libc: 0, kernel: 0 }
  for (const [, percent, dso] of report.matchAll(/^\s+([\d.]+)%\s+(\S+)/gm)) {
    if (dso.endsWith(".node")) share.addon += Number(percent)
    else if (dso.startsWith("libc")) share.libc += Number(percent)
    else if (dso.includes("kernel")) share.kernel += Number(percent)
  }
  return share
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const ci95 = (xs) =>
  (1.96 * Math.sqrt(xs.reduce((a, b) => a + (b - mean(xs)) ** 2, 0) / (xs.length - 1))) /
  Math.sqrt(xs.length)
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

mkdirSync(out, { recursive: true })
const results = { timing: {}, perf: [] }
const lines = ["## Server CPU per request, paired by round (below 1 is a gain)", ""]
lines.push("| workload | pair | rounds | median | mean +- 95% | base us/req | cores |")
lines.push("|---|---|---:|---:|---:|---:|---:|")
for (const [name, path] of Object.entries(paths)) {
  const rows = []
  const keys = Object.keys(variants)
  for (let round = 0; round < rounds; round++) {
    const row = {}
    for (let i = 0; i < keys.length; i++) {
      const key = keys[(i + round) % keys.length]
      row[key] = await withServer(variants[key], path, measure)
    }
    rows.push(row)
    console.log(name, round, JSON.stringify(row))
  }
  results.timing[name] = rows
  const good = rows.filter((row) => keys.every((key) => !row[key].bad))
  for (const key of ["branch", "base2"]) {
    const ratios = good.map((row) => row[key].us / row.base.us)
    lines.push(
      `| ${name} | ${key}/base | ${good.length} | ${median(ratios).toFixed(3)} | ${mean(ratios).toFixed(3)} +- ${ci95(ratios).toFixed(3)} | ${median(good.map((row) => row.base.us)).toFixed(3)} | ${median(good.map((row) => row.base.cores)).toFixed(2)} |`,
    )
  }
}

for (let round = 0; round < perfRounds; round++) {
  const row = {}
  for (const key of round % 2 ? ["base", "branch"] : ["branch", "base"]) {
    row[key] = await withServer(variants[key], "/ping", profile)
  }
  results.perf.push(row)
  console.log("perf", round, JSON.stringify(row))
}
lines.push("", "## CPU samples on GET /ping by object (% of the server process)", "")
lines.push("| object | base | branch | base - branch, mean +- 95% |")
lines.push("|---|---:|---:|---:|")
for (const object of ["addon", "libc", "kernel"]) {
  const base = results.perf.map((row) => row.base[object])
  const branch = results.perf.map((row) => row.branch[object])
  const diff = base.map((value, i) => value - branch[i])
  lines.push(
    `| ${object} | ${mean(base).toFixed(2)} | ${mean(branch).toFixed(2)} | ${mean(diff).toFixed(2)} +- ${ci95(diff).toFixed(2)} |`,
  )
}

const summary = `${lines.join("\n")}\n`
console.log(summary)
writeFileSync(join(out, "ab.json"), JSON.stringify(results, null, 2))
writeFileSync(join(out, "ab.md"), summary)
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
