/**
 * Runs the Autobahn fuzzing client (pinned image, needs Docker) against `server.mjs` and fails on
 * any case it marks failed. `AUTOBAHN_CASES` narrows the run, comma separated. Case 9.* measures
 * throughput rather than conformance and is left out.
 *
 * The client keeps every finished case's traffic until it writes its report, and the compression
 * cases (12 and 13) together outgrow a CI runner's memory. They run one subgroup to a container.
 * A client that dies is reported with the case it was on, both processes' memory and the kernel log.
 */
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { freemem, tmpdir, totalmem } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { startServer } from "./ready.mjs"

const IMAGE =
  "crossbario/autobahn-testsuite@sha256:519915fb568b04c9383f70a1c405ae3ff44ab9e35835b085239c258b6fac3074"
const linux = process.platform === "linux"
let container
const SAMPLE_MS = 2_000
/** A command's output, or why there is none: a diagnostic must not replace the failure. */
const read = (command, args) => {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    return `unavailable: ${String(error.stderr || error.message).trim()}`
  }
}
const mib = (bytes) => `${Math.round(bytes / 1048576)} MiB`

const batch = (cases, exclude = []) => ({ cases, exclude: ["9.*", ...exclude] })
// The first batch is everything else, so a group the suite gains still runs.
const batches =
  process.env.AUTOBAHN_CASES === undefined
    ? [
        batch(["*"], ["12.*", "13.*"]),
        ...[1, 2, 3, 4, 5].map((group) => batch([`12.${group}.*`])),
        ...[1, 2, 3, 4, 5, 6, 7].map((group) => batch([`13.${group}.*`])),
      ]
    : [batch(process.env.AUTOBAHN_CASES.split(","))]

const { server, port } = await startServer({ WS_DEFLATE: "1" })
let serverExit
server.on("exit", (code, signal) => {
  serverExit = `code ${code}, signal ${signal}`
})
const lines = []
const samples = []
let currentCase = "none"
let peakServer = 0
let lowestFree = Number.POSITIVE_INFINITY

const keep = (stream) => {
  createInterface({ input: stream }).on("line", (line) => {
    currentCase = /^Running test case ID (\S+)/.exec(line)?.[1] ?? currentCase
    lines.push(line)
    if (lines.length > 40) lines.shift()
  })
}

const sample = () => {
  const rss = Number(read("ps", ["-o", "rss=", "-p", String(server.pid)])) * 1024 || 0
  const free = freemem()
  peakServer = Math.max(peakServer, rss)
  lowestFree = Math.min(lowestFree, free)
  const client = read("docker", ["stats", "--no-stream", "--format", "{{.MemUsage}}", container])
  samples.push(
    `case ${currentCase}: server ${mib(rss)}, client ${client.trim()}, host free ${mib(free)}`,
  )
  if (samples.length > 30) samples.shift()
}

const report = (status, signal) => {
  console.error(
    `\nThe fuzzing client failed: status ${status}, signal ${signal}, case ${currentCase}`,
  )
  console.error(`server: ${serverExit ?? "still running"}`)
  const state = "OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}} Error={{.State.Error}}"
  console.error(`container: ${read("docker", ["inspect", "--format", state, container]).trim()}`)
  console.error(`host memory: ${mib(totalmem())} total`)
  console.error(`--- memory, last ${samples.length} samples\n${samples.join("\n")}`)
  console.error(`--- client output, last ${lines.length} lines\n${lines.join("\n")}`)
  if (!linux) return
  const kernel = read("sudo", ["-n", "dmesg"])
    .split("\n")
    .filter((line) => /oom|out of memory|killed process|segfault/i.test(line))
  console.error(`--- kernel log\n${kernel.slice(-20).join("\n") || "nothing about a kill"}`)
}

/** Run one batch in its own container and return its `[case, result]` pairs. */
const run = async ({ cases, exclude }, index) => {
  const work = mkdtempSync(join(tmpdir(), "autobahn-"))
  mkdirSync(join(work, "config"))
  mkdirSync(join(work, "reports"))
  // The container's user writes the report.
  chmodSync(join(work, "reports"), 0o777)
  const host = linux ? "127.0.0.1" : "host.docker.internal"
  writeFileSync(
    join(work, "config", "fuzzingclient.json"),
    JSON.stringify({
      outdir: "/reports",
      servers: [{ agent: "nifra-engine", url: `ws://${host}:${port}/ws` }],
      cases,
      "exclude-cases": exclude,
      "exclude-agent-cases": {},
    }),
  )
  container = `autobahn-${process.pid}-${index}`
  // Not `--rm`: the container's state is what says whether the kernel killed it.
  const client = spawn(
    "docker",
    [
      "run",
      "--name",
      container,
      "--platform",
      "linux/amd64",
      ...(linux ? ["--network", "host"] : []),
      "-e",
      "PYTHONUNBUFFERED=1",
      "-v",
      `${join(work, "config")}:/config:ro`,
      "-v",
      `${join(work, "reports")}:/reports`,
      IMAGE,
      "wstest",
      "-m",
      "fuzzingclient",
      "-s",
      "/config/fuzzingclient.json",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  )
  keep(client.stdout)
  keep(client.stderr)
  const sampler = setInterval(sample, SAMPLE_MS)
  const [status, signal] = await once(client, "close")
  clearInterval(sampler)
  // A run shorter than one interval is still measured once.
  sample()
  if (status !== 0) {
    report(status, signal)
    throw new Error(`the fuzzing client exited with status ${status}`)
  }
  read("docker", ["rm", "--force", container])
  const written = JSON.parse(readFileSync(join(work, "reports", "index.json"), "utf8"))
  const results = Object.entries(written["nifra-engine"] ?? {})
  console.log(`${cases.join(",")}: ${results.length} cases`)
  return results
}

let failed = []
try {
  const cases = []
  for (const [index, entry] of batches.entries()) cases.push(...(await run(entry, index)))
  console.log(`peak server memory ${mib(peakServer)}, lowest host free ${mib(lowestFree)}`)
  const accepted = new Set(["OK", "NON-STRICT", "INFORMATIONAL"])
  failed = cases
    .filter(([, r]) => !accepted.has(r.behavior) || !accepted.has(r.behaviorClose))
    .map(([name, r]) => `${name} ${r.behavior}/${r.behaviorClose}`)
  console.log(`${cases.length} cases, ${failed.length} failed`)
  for (const entry of failed.slice(0, 40)) console.log(entry)
  if (cases.length === 0) failed = ["no case ran"]
} finally {
  read("docker", ["rm", "--force", container])
  server.kill()
}
if (failed.length > 0) process.exit(1)
