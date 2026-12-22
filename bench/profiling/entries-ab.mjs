// Linux only. A/B of the two the-benchmarker entries on their static and dynamic routes, run unmodified:
// throughput, latency tail, server CPU per request and connection spread, then syscall counts
// and a perf profile. Env: APPS (holds nifra/ and moro/), LOAD (the benchmark checkout root with
// .load_scripts/), OUT, ROUNDS, DURATION, RELEASED_ADDON and BRANCH_ADDON (the nifra entry runs once
// on each, both built from source alike).

import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const APPS = resolve(process.env.APPS ?? "apps")
const LOAD = resolve(process.env.LOAD ?? "load")
const OUT = resolve(process.env.OUT ?? "bench-out")
const ROUNDS = Number(process.env.ROUNDS ?? 5)
const DURATION = Number(process.env.DURATION ?? 8)
const PORT = 3000
const addon = (name) => {
  const path = process.env[name]
  if (path === undefined || !existsSync(path)) throw new Error(`${name} must name an addon`)
  return { app: "nifra", env: { NIFRA_RUST_ENGINE_PATH: resolve(path) } }
}
const SERVERS = {
  released: addon("RELEASED_ADDON"),
  branch: addon("BRANCH_ADDON"),
  moro: { app: "moro", env: {} },
}
const TARGETS = Object.keys(SERVERS)
const LEVELS = [64, 512]
const PROFILE_LEVELS = [64, 512]
const ROUTES = [
  { name: "GET /", slug: "root", path: "/", script: "default.lua" },
  { name: "POST /user", slug: "user-post", path: "/user", script: "user_post.lua" },
  { name: "GET /user/:id", slug: "user-id", path: "/user/12345678", script: "user_id.lua" },
  {
    name: "GET /serialization",
    slug: "serialization",
    path: "/serialization",
    script: "serialization.lua",
  },
  {
    name: "POST /deserialization",
    slug: "deserialization",
    path: "/deserialization",
    script: "deserialization.lua",
  },
  { name: "POST /upload", slug: "upload", path: "/upload", script: "upload.lua" },
]

const cpus = availableParallelism()
if (cpus < 2) throw new Error("needs at least 2 CPUs")
const half = Math.floor(cpus / 2)
const SERVER_CPUS = `0-${half - 1}`
const LOAD_CPUS = `${half}-${cpus - 1}`
const url = (route) => `http://127.0.0.1:${PORT}${route.path}`

mkdirSync(OUT, { recursive: true })

function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((done) => child.once("exit", done))
}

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

// utime + stime in clock ticks; USER_HZ is 100 on every Linux ABI.
function cpuTicks(pids) {
  return pids.reduce((sum, pid) => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    return sum + Number(fields[11]) + Number(fields[12])
  }, 0)
}

const alive = (pid) =>
  existsSync(`/proc/${pid}`) && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))

async function withServer(target, extra, body) {
  const { app, env } = SERVERS[target]
  const child = spawn("taskset", ["-c", SERVER_CPUS, "node", "cluster.mjs"], {
    cwd: join(APPS, app),
    env: { ...process.env, NODE_APP: "app.mjs", ...env, ...extra },
    stdio: ["ignore", "inherit", "inherit"],
  })
  let pids = [child.pid]
  try {
    const deadline = Date.now() + 20_000
    for (;;) {
      const status = await fetch(url(ROUTES[0]), {
        headers: { connection: "close" },
      }).then(
        (r) => r.status,
        () => 0,
      )
      if (status === 200) break
      if (status !== 0) throw new Error(`${target} answered ${status} at startup`)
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
    // A surviving worker would share the port with the next target.
    for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL")
    await exited(child)
  }
}

function wrk(route, connections, seconds) {
  return output("taskset", [
    "-c",
    LOAD_CPUS,
    "wrk",
    "--latency",
    `-t${cpus - half}`,
    `-c${connections}`,
    `-d${seconds}s`,
    "-H",
    "Connection: keep-alive",
    "-s",
    join(LOAD, ".load_scripts", route.script),
    url(route),
    LOAD,
  ])
}

const MS = { us: 0.001, ms: 1, s: 1000 }

function parseWrk(text) {
  if (/Non-2xx|Socket errors/.test(text)) throw new Error(`wrk saw errors:\n${text}`)
  const find = (pattern) => {
    const match = pattern.exec(text)
    if (match === null) throw new Error(`unreadable wrk output:\n${text}`)
    return match
  }
  const percentile = (p) => {
    const [, value, unit] = find(new RegExp(`\\s${p}%\\s+([\\d.]+)(us|ms|s)`))
    return Number(value) * MS[unit]
  }
  return {
    requests: Number(find(/(\d+) requests in/)[1]),
    rps: Number(find(/Requests\/sec:\s+([\d.]+)/)[1]),
    p50: percentile(50),
    p90: percentile(90),
    p99: percentile(99),
  }
}

// Established server-side connections per worker: SO_REUSEPORT spreads by hash, and an uneven
// spread shows up as tail latency.
function spread(pids) {
  const counts = new Map(pids.slice(1).map((pid) => [pid, 0]))
  const sockets = execFileSync("ss", ["-Htnp", "state", "established", `( sport = :${PORT} )`], {
    encoding: "utf8",
  })
  for (const [, pid] of sockets.matchAll(/pid=(\d+)/g)) {
    const key = Number(pid)
    if (counts.has(key)) counts.set(key, counts.get(key) + 1)
  }
  return [...counts.values()]
}

async function measure(target, route, connections) {
  return withServer(target, {}, async (pids) => {
    await wrk(route, connections, 2)
    const before = cpuTicks(pids)
    const load = wrk(route, connections, DURATION)
    await sleep((DURATION * 1000) / 2)
    const workers = spread(pids)
    const result = parseWrk(await load)
    const cpu = ((cpuTicks(pids) - before) * 10_000) / result.requests
    return { ...result, cpu, workers }
  })
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function summarize(samples) {
  const lines = [
    `Server CPUs ${SERVER_CPUS}, load CPUs ${LOAD_CPUS}, ${ROUNDS} rounds of ${DURATION}s. Medians.`,
    "",
    "| route | conns | target | req/s | CPU us/req | p50 ms | p90 ms | p99 ms | max conns on one worker |",
    "|---|---|---|---|---|---|---|---|---|",
  ]
  for (const route of ROUTES) {
    for (const connections of LEVELS) {
      for (const target of TARGETS) {
        const rows = samples.filter(
          (s) => s.route === route.name && s.connections === connections && s.target === target,
        )
        if (rows.length === 0) continue
        const of = (key) => median(rows.map((row) => row[key]))
        lines.push(
          `| ${route.name} | ${connections} | ${target} | ${of("rps").toFixed(0)} | ${of("cpu").toFixed(2)} | ${of("p50").toFixed(3)} | ${of("p90").toFixed(3)} | ${of("p99").toFixed(3)} | ${median(rows.map((row) => Math.max(...row.workers)))} |`,
        )
      }
    }
  }
  lines.push(
    "",
    "Server CPU per request, paired by round: median ratio, and rounds where the first used less.",
    "",
    "| route | conns | branch / released | branch / moro | released / moro |",
    "|---|---|---|---|---|",
  )
  for (const route of ROUTES) {
    for (const connections of LEVELS) {
      const cell = (a, b) => {
        const ratios = []
        for (let round = 0; round < ROUNDS; round++) {
          const cpu = (target) =>
            samples.find(
              (s) =>
                s.round === round &&
                s.route === route.name &&
                s.connections === connections &&
                s.target === target,
            )?.cpu
          if (cpu(a) !== undefined && cpu(b) !== undefined) ratios.push(cpu(a) / cpu(b))
        }
        if (ratios.length === 0) return "-"
        const less = ratios.filter((ratio) => ratio < 1).length
        return `${median(ratios).toFixed(3)} (${less}/${ratios.length})`
      }
      lines.push(
        `| ${route.name} | ${connections} | ${cell("branch", "released")} | ${cell("branch", "moro")} | ${cell("released", "moro")} |`,
      )
    }
  }
  return `${lines.join("\n")}\n`
}

async function syscalls(target, route) {
  const file = join(OUT, `strace-${target}-${route.slug}.txt`)
  await withServer(target, {}, async (pids) => {
    await wrk(route, 64, 2)
    const strace = spawn(
      "strace",
      ["-f", "-c", "-o", file, ...pids.flatMap((p) => ["-p", `${p}`])],
      {
        stdio: ["ignore", "ignore", "inherit"],
      },
    )
    await sleep(1000)
    if (strace.exitCode !== null) throw new Error("strace could not attach")
    const { requests } = parseWrk(await wrk(route, 64, 3))
    strace.kill("SIGINT")
    await exited(strace)
    writeFileSync(file, `requests during trace: ${requests}\n${readFileSync(file, "utf8")}`)
  })
}

async function profile(target, route, connections, env) {
  const stem = join(OUT, `perf-${target}-${route.slug}-c${connections}`)
  await withServer(target, env, async (pids) => {
    await wrk(route, connections, 2)
    const load = wrk(route, connections, DURATION + 2)
    await sleep(1000)
    await output("perf", [
      "record",
      "-e",
      "cpu-clock",
      "-F",
      "4000",
      "-p",
      pids.slice(1).join(","),
      "-o",
      `${stem}.data`,
      "--",
      "sleep",
      `${DURATION}`,
    ])
    await load
    for (const [suffix, sort] of [
      ["dso", "dso"],
      ["sym", "dso,sym"],
    ]) {
      const report = await output("perf", [
        "report",
        "-i",
        `${stem}.data`,
        "--no-children",
        "--percent-limit",
        "0.15",
        "--sort",
        sort,
      ])
      writeFileSync(`${stem}-${suffix}.txt`, report)
    }
  })
}

async function attempt(label, run) {
  try {
    return await run()
  } catch (error) {
    console.error(`${label} failed:`, error)
    process.exitCode = 1
  }
}

const samples = []
for (let round = 0; round < ROUNDS; round++) {
  const first = round % TARGETS.length
  const order = [...TARGETS.slice(first), ...TARGETS.slice(0, first)]
  for (const route of ROUTES) {
    for (const connections of LEVELS) {
      for (const target of order) {
        const result = await attempt(`${target} ${route.name} c${connections}`, () =>
          measure(target, route, connections),
        )
        if (result === undefined) continue
        const sample = { round, route: route.name, connections, target, ...result }
        samples.push(sample)
        console.log(JSON.stringify(sample))
      }
    }
  }
}
writeFileSync(join(OUT, "samples.json"), JSON.stringify(samples, null, 1))
writeFileSync(join(OUT, "summary.md"), summarize(samples))

for (const route of ROUTES) {
  for (const target of TARGETS) {
    await attempt(`strace ${target} ${route.name}`, () => syscalls(target, route))
    // Without the second flag every interpreted JS frame reads as one V8 trampoline.
    const perfEnv = { NODE_OPTIONS: "--perf-basic-prof --interpreted-frames-native-stack" }
    for (const connections of PROFILE_LEVELS) {
      await attempt(`perf ${target} ${route.name} c${connections}`, () =>
        profile(target, route, connections, perfEnv),
      )
    }
  }
}
