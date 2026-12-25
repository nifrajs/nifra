// Temporary: JSON depth cap checked after the runtime parses (post) against before (pre).
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { cpus } from "node:os"
import { resolve } from "node:path"
import { readCoreSplit } from "../ci/host.ts"
import { pinned } from "../pinning.ts"

const PRE = resolve(import.meta.dir, "../..")
const POST = resolve(process.env.POST_DIR ?? "")
const ROUNDS = Number(process.env.ROUNDS ?? 10)
const SECONDS = Number(process.env.SECONDS_PER_SAMPLE ?? 5)
const split = readCoreSplit()
const serverCpus = split?.server.join(",")
const loadCpus = split?.load.join(",")

const items = (n: number) =>
  JSON.stringify({
    items: Array.from({ length: n }, (_, id) => ({
      id,
      name: `item-${id}`,
      tags: ["a", "b"],
      meta: { active: true, score: 1.5 },
    })),
  })
const PAYLOADS: Record<string, string> = {
  small: '{"name":"Ada","age":36}',
  "objects-4k": items(45),
  "objects-64k": items(720),
  "string-64k": JSON.stringify({ text: "lorem ipsum ".repeat(5400) }),
  "rejected-64k": "[".repeat(32768) + "]".repeat(32768),
}
const VARIANTS = [
  { name: "off", tree: POST, mode: "off" },
  { name: "post", tree: POST, mode: "on" },
  { name: "pre", tree: PRE, mode: "on" },
  { name: "skip", tree: PRE, mode: "on", scan: "skip" },
] as const

async function bundleNode(tree: string): Promise<string> {
  const out = `${tree}/bench/json-depth/dist/serve-node.js`
  const build = Bun.spawn(
    ["bun", "build", "bench/json-depth/serve-node.ts", "--target=node", `--outfile=${out}`],
    { cwd: tree, stdout: "inherit", stderr: "inherit" },
  )
  if ((await build.exited) !== 0) throw new Error(`node bundle failed in ${tree}`)
  const preParse = (await Bun.file(out).text()).includes("needsText")
  if (preParse !== (tree === PRE)) throw new Error(`${out} holds the other tree's code`)
  return out
}

const post = (port: number, body: string) =>
  fetch(`http://127.0.0.1:${port}/p`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  })

async function ready(port: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    try {
      await (await post(port, "{}")).text()
      return
    } catch {
      await Bun.sleep(50)
    }
  }
  throw new Error(`no server on ${port}`)
}

async function load(port: number, file: string, seconds: number, status: string): Promise<number> {
  const command = ["oha", "-c", "64", "-z", `${seconds}s`, "--no-tui", "--output-format", "json"]
  command.push("-m", "POST", "-D", file, "-H", "content-type: application/json")
  command.push(`http://127.0.0.1:${port}/p`)
  const proc = Bun.spawn(pinned(command, loadCpus), { stdout: "pipe", stderr: "inherit" })
  const out = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0) throw new Error("oha failed")
  const json = JSON.parse(out)
  const codes = Object.keys(json.statusCodeDistribution)
  if (codes.length !== 1 || codes[0] !== status) throw new Error(`${file}: statuses ${codes}`)
  return json.summary.requestsPerSec
}

const sorted = (values: readonly number[]) => [...values].sort((a, b) => a - b)
const median = (values: readonly number[]) => {
  const s = sorted(values)
  return (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2
}
// Second-lowest to second-highest of 10 rounds: about a 98% interval for the median.
const interval = (values: readonly number[]) => {
  const s = sorted(values)
  const cut = s.length >= 8 ? 1 : 0
  return `${(s[cut]! * 100).toFixed(1)}-${(s[s.length - 1 - cut]! * 100).toFixed(1)}`
}
const cell = (values: readonly number[]) =>
  `${(median(values) * 100).toFixed(1)}% (${interval(values)})`

mkdirSync(`${import.meta.dir}/dist`, { recursive: true })
for (const [name, body] of Object.entries(PAYLOADS))
  writeFileSync(`${import.meta.dir}/dist/${name}.json`, body)
const nodeBundles = { [PRE]: await bundleNode(PRE), [POST]: await bundleNode(POST) }

const report = (line: string) => {
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`)
}
report(`CPU ${cpus()[0]?.model}; bun ${Bun.version}; ${ROUNDS} rounds x ${SECONDS}s`)

let port = 4100
for (const runtime of ["bun", "node"]) {
  const servers = VARIANTS.map((variant) => {
    const at = port++
    const command =
      runtime === "bun"
        ? ["bun", `${variant.tree}/bench/json-depth/serve-bun.ts`, String(at), variant.mode]
        : ["node", nodeBundles[variant.tree]!, String(at), variant.mode]
    const proc = Bun.spawn(pinned(command, serverCpus), {
      cwd: variant.tree,
      env: {
        ...process.env,
        NODE_ENV: "production",
        DEPTH_SCAN: "scan" in variant ? variant.scan : "walk",
      },
      stdout: "inherit",
      stderr: "inherit",
    })
    return { ...variant, port: at, proc }
  })
  try {
    for (const server of servers) {
      await ready(server.port)
      const deep = (await post(server.port, PAYLOADS["rejected-64k"]!)).status
      const want = server.mode === "off" ? 200 : 400
      if (deep !== want) throw new Error(`${runtime} ${server.name}: deep body answered ${deep}`)
    }
    report(`\n## ${runtime}: req/s, median of paired rounds (interval)`)
    report(
      "| payload | bytes | post req/s | post vs off | pre vs off | skip vs off | pre vs post | skip vs post |",
    )
    report("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for (const [name, body] of Object.entries(PAYLOADS)) {
      const file = `${import.meta.dir}/dist/${name}.json`
      const rejected = name.startsWith("rejected")
      const status = (mode: string) => (rejected && mode === "on" ? "400" : "200")
      for (const s of servers) await load(s.port, file, 3, status(s.mode))
      const rps: Record<string, number[]> = { off: [], post: [], pre: [], skip: [] }
      for (let round = 0; round < ROUNDS; round++) {
        for (let i = 0; i < servers.length; i++) {
          const s = servers[(i + round) % servers.length]!
          rps[s.name]!.push(await load(s.port, file, SECONDS, status(s.mode)))
        }
      }
      const ratio = (a: string, b: string) => rps[a]!.map((v, i) => v / rps[b]![i]!)
      // A rejected body has no "off" comparison: with no cap it is accepted, which is other work.
      const vsOff = (v: string) => (rejected ? "-" : cell(ratio(v, "off")))
      report(
        `| ${name} | ${body.length} | ${Math.round(median(rps.post!))} | ${vsOff("post")} | ${vsOff("pre")} | ${vsOff("skip")} | ${cell(ratio("pre", "post"))} | ${cell(ratio("skip", "post"))} |`,
      )
    }
  } finally {
    for (const server of servers) server.proc.kill()
  }
}
