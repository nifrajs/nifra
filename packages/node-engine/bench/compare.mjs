// Rotated, serial comparison of servers under wrk on one Linux box.
// usage: node compare.mjs   (configuration is env: ROUNDS, TARGETS, WORKLOADS, DURATION, OUT)
// An "#2" suffix on a target repeats it as an A/A control: its gap to the original is noise.
// SERVER names another server script; a target starting with `bun-` is run by Bun instead of Node.
import { execFileSync, spawn } from "node:child_process"
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"

const here = dirname(fileURLToPath(import.meta.url))
const env = process.env
const rounds = Number(env.ROUNDS ?? 5)
const duration = Number(env.DURATION ?? 6)
const targets = (
  env.TARGETS ||
  "raw-nifra-engine,raw-uws,raw-node,raw-moro-engine,nifra-engine,nifra-engine-host,nifra-uws,nifra-node,moro,nifra-engine#2"
).split(",")
const out = env.OUT ?? "bench-out"
const server = env.SERVER ?? join(here, "server.mjs")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const heavy = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  Cookie: "session=abcdef0123456789abcdef0123456789; theme=dark; _ga=GA1.2.123456789.1700000000",
  Referer: "http://127.0.0.1/",
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Dest": "document",
  "Sec-Ch-Ua": '"Chromium";v="130", "Not?A_Brand";v="99"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"macOS"',
  "Upgrade-Insecure-Requests": "1",
  "Cache-Control": "max-age=0",
}
const json = (name) => `{"name":"${name}"}`
// POST /quote of bench/blood: `expect` is checked once per server, so no target is timed while
// answering something else.
const quote = (lines, expect) => ({
  method: "POST",
  path: "/quote",
  body: JSON.stringify({ lines }),
  headers: { "Content-Type": "application/json" },
  expect,
})
const workloads = {
  quote: quote(
    [
      { cents: 250, qty: 4 },
      { cents: 1999, qty: 3 },
    ],
    { total_cents: 6997, discount_cents: 0 },
  ),
  quote500: quote(Array(500).fill({ cents: 250, qty: 4 }), {
    total_cents: 450_000,
    discount_cents: 50_000,
  }),
  get: { method: "GET", path: "/user/7" },
  getheavy: { method: "GET", path: "/user/7", headers: heavy },
  post13: {
    method: "POST",
    path: "/users",
    body: json("ab"),
    headers: { "Content-Type": "application/json" },
  },
  post1k: {
    method: "POST",
    path: "/users",
    body: json("a".repeat(1024 - 11)),
    headers: { "Content-Type": "application/json" },
  },
  // The routes of the web-frameworks benchmark that the nifra entries serve (entry-* targets).
  entryroot: { method: "GET", path: "/" },
  entryuser: { method: "GET", path: "/user/12345678" },
  entrypost: { method: "POST", path: "/user", body: "" },
  serialization: { method: "GET", path: "/serialization?seed=abcdefgh" },
  deserialization: {
    method: "POST",
    path: "/deserialization",
    body: JSON.stringify({ items: Array.from({ length: 100 }, (_, i) => ({ id: i * 7 + 1 })) }),
    headers: { "Content-Type": "application/json" },
  },
  upload: {
    method: "POST",
    path: "/upload",
    body: `--B0und4ry\r\nContent-Disposition: form-data; name="file"; filename="payload.bin"\r\nContent-Type: application/octet-stream\r\n\r\n${"a".repeat(262144)}\r\n--B0und4ry--\r\n`,
    headers: { "Content-Type": "multipart/form-data; boundary=B0und4ry" },
  },
}
// The default run is the four legacy workloads, which every legacy target serves; the entry-* ones
// answer other routes and are chosen by name.
const names = (env.WORKLOADS || "get,getheavy,post13,post1k").split(",")

mkdirSync(out, { recursive: true })
// Quoted, not a long bracket: `[[==[` would open one as a table index.
const luaString = (s) => JSON.stringify(s)
const luaFor = (name) => {
  const w = workloads[name]
  const lines = [`wrk.method = "${w.method}"`]
  if (w.body !== undefined) lines.push(`wrk.body = ${luaString(w.body)}`)
  for (const [k, v] of Object.entries(w.headers ?? {}))
    lines.push(`wrk.headers[${luaString(k)}] = ${luaString(v)}`)
  const path = join(out, `${name}.lua`)
  writeFileSync(path, `${lines.join("\n")}\n`)
  return path
}
const scripts = Object.fromEntries(names.map((n) => [n, luaFor(n)]))

// Server and client on separate cores when there are enough; otherwise unpinned. The sets are the
// CPUs this process may actually use, which a container can restrict to ids that do not start at 0.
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
        threads: Math.min(usable.length - half, 64),
      }
    : undefined
const withPin = (set, cmd, args) =>
  pin === undefined ? [cmd, args] : ["taskset", ["-c", set, cmd, ...args]]

const cpuTimes = () => {
  try {
    const f = readFileSync("/proc/stat", "utf8")
      .split("\n")[0]
      .trim()
      .split(/\s+/)
      .slice(1)
      .map(Number)
    return { total: f.reduce((x, y) => x + y, 0), steal: f[7] ?? 0 }
  } catch {
    return { total: 1, steal: 0 }
  }
}
const wrk = (name, url) => {
  const before = cpuTimes()
  const [cmd, args] = withPin(pin?.client, "wrk", [
    `-t${pin?.threads ?? 2}`,
    "-c64",
    `-d${duration}s`,
    "-s",
    scripts[name],
    url,
  ])
  const text = execFileSync(cmd, args).toString()
  const after = cpuTimes()
  const rps = Number(/Requests\/sec:\s+([\d.]+)/.exec(text)?.[1])
  return {
    rps,
    bad: /Non-2xx|Socket errors/.test(text),
    steal: (100 * (after.steal - before.steal)) / Math.max(1, after.total - before.total),
  }
}

const results = {}
for (const name of names) {
  results[name] = {}
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[(i + round) % targets.length]
      // fetch refuses some ports (6000, 6665-6669), so the range has none of them.
      const port = 7100 + Math.floor(Math.random() * 800)
      const stack = target.replace(/#\d$/, "")
      // `pure-blood` is a native binary, so it takes only the port.
      const [cmd, args] =
        stack === "pure-blood"
          ? withPin(pin?.server, env.PURE_BLOOD, [String(port)])
          : withPin(pin?.server, stack.startsWith("bun-") ? "bun" : "node", [
              server,
              stack,
              String(port),
            ])
      const child = spawn(cmd, args, {
        env: { ...env, NODE_ENV: "production" },
        stdio: ["ignore", "ignore", "inherit"],
      })
      let run
      try {
        await sleep(3000)
        if (child.exitCode !== null)
          throw new Error(`${target} exited with ${child.exitCode} before it served`)
        const url = `http://127.0.0.1:${port}${workloads[name].path}`
        const { method, headers, body, expect } = workloads[name]
        if (expect !== undefined) {
          const reply = await (await fetch(url, { method, headers, body })).json()
          if (!isDeepStrictEqual(reply, expect))
            throw new Error(`${name} on ${target}: replied ${JSON.stringify(reply)}`)
        }
        if (wrk(name, url).bad)
          throw new Error(`${name} on ${target}: warm-up got non-2xx or socket errors`)
        run = wrk(name, url)
        if (run.bad)
          throw new Error(`${name} on ${target}: the measured run got non-2xx or socket errors`)
      } finally {
        child.kill("SIGTERM")
      }
      await sleep(800)
      results[name][target] = [...(results[name][target] ?? []), run]
      console.error(
        `${name} r${round} ${target} ${Math.round(run.rps)} steal=${run.steal.toFixed(1)}%${run.bad ? " BAD" : ""}`,
      )
    }
  }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const rows = [
  "| workload | target | median rps | spread | vs moro | vs uws | bad | max steal |",
  "|---|---|---:|---:|---:|---:|---:|---:|",
]
for (const name of names) {
  const baseline = (target) =>
    results[name][target] === undefined
      ? undefined
      : median(results[name][target].map((r) => r.rps))
  const moro = baseline("moro") ?? baseline("entry-moro")
  const uws = baseline("nifra-uws")
  const ratio = (med, base) => (base === undefined ? "-" : (med / base).toFixed(3))
  for (const [target, runs] of Object.entries(results[name])) {
    const med = median(runs.map((r) => r.rps))
    const spread = (Math.max(...runs.map((r) => r.rps)) - Math.min(...runs.map((r) => r.rps))) / med
    rows.push(
      `| ${name} | ${target} | ${Math.round(med)} | ${(100 * spread).toFixed(1)}% | ${ratio(med, moro)} | ${ratio(med, uws)} | ${runs.filter((r) => r.bad).length} | ${Math.max(...runs.map((r) => r.steal)).toFixed(1)}% |`,
    )
  }
}
// What each framework costs over its own engine: the same three routes, the same bytes, the same checks
// in the `raw-*` target, so the ratio is the framework layer and nothing else.
const LAYERS = [
  ["nifra on the Rust engine", "nifra-engine", "raw-nifra-engine"],
  ["nifra on uWebSockets.js", "nifra-uws", "raw-uws"],
  ["nifra on node:http", "nifra-node", "raw-node"],
  ["Moro", "moro", "raw-moro-engine"],
]
const layerRows = [
  "| workload | stack | framework rps | raw rps | framework / raw |",
  "|---|---|---:|---:|---:|",
]
for (const name of names) {
  for (const [label, framework, raw] of LAYERS) {
    if (results[name][framework] === undefined || results[name][raw] === undefined) continue
    const f = median(results[name][framework].map((r) => r.rps))
    const r = median(results[name][raw].map((x) => x.rps))
    layerRows.push(
      `| ${name} | ${label} | ${Math.round(f)} | ${Math.round(r)} | ${(f / r).toFixed(3)} |`,
    )
  }
}
// The same server and route with the handler in Blood and in TypeScript.
const handlerRows = []
for (const name of names) {
  for (const stack of ["engine", "uws", "node", "bun"]) {
    const [blood, raw, ts] = ["blood", "blood-raw", "ts"].map((handler) => {
      const runs = results[name][`${stack}-${handler}`]
      return runs === undefined ? undefined : median(runs.map((r) => r.rps))
    })
    if (blood === undefined || raw === undefined || ts === undefined) continue
    handlerRows.push(
      `| ${name} | ${stack} | ${Math.round(blood)} | ${Math.round(raw)} | ${Math.round(ts)} | ${(blood / ts).toFixed(3)} | ${(raw / ts).toFixed(3)} |`,
    )
  }
}
if (handlerRows.length > 0)
  handlerRows.unshift(
    "| workload | server | Blood rps | Blood raw-body rps | TypeScript rps | Blood / TS | raw / TS |",
    "|---|---|---:|---:|---:|---:|---:|",
  )
// A table with only its two header lines has nothing to show.
const table = [rows, layerRows, handlerRows]
  .filter((r) => r.length > 2)
  .map((r) => r.join("\n"))
  .join("\n\n")
console.log(table)
writeFileSync(
  join(out, "engine-compare.json"),
  JSON.stringify({ rounds, duration, targets, pin, results }, null, 2),
)
writeFileSync(join(out, "engine-compare.md"), `${table}\n`)
if (env.GITHUB_STEP_SUMMARY)
  appendFileSync(env.GITHUB_STEP_SUMMARY, `## ${env.TITLE ?? "Engine compare"}\n\n${table}\n`)
