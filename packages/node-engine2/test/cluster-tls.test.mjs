import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import https from "node:https"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import readline from "node:readline"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { HAS_NATIVE_ENGINE, TARGET_ENGINE } from "./helpers/targets.mjs"

const SKIP = !HAS_NATIVE_ENGINE || TARGET_ENGINE !== "v2" || process.platform === "win32"
const PRIMARY = fileURLToPath(new URL("./helpers/cluster-primary.mjs", import.meta.url))

function makeCerts() {
  const dir = mkdtempSync(path.join(tmpdir(), "nifra-cluster-"))
  const make = (name, cn) => {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        `${name}.key`,
        "-out",
        `${name}.crt`,
        "-days",
        "1",
        "-subj",
        `/CN=${cn}`,
        "-addext",
        `subjectAltName=DNS:${cn},IP:127.0.0.1`,
      ],
      { cwd: dir, stdio: "pipe" },
    )
    return {
      cert: readFileSync(path.join(dir, `${name}.crt`)).toString("base64"),
      key: readFileSync(path.join(dir, `${name}.key`)).toString("base64"),
    }
  }
  return {
    certs: { primary: make("primary", "primary.test"), rotated: make("rotated", "rotated.test") },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once("error", reject)
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

function peerCn(port) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: "127.0.0.1", port, path: "/", agent: false, rejectUnauthorized: false },
      (res) => {
        const cn = res.socket.getPeerCertificate()?.subject?.CN
        res.resume()
        res.on("end", () => resolve({ status: res.statusCode, cn }))
      },
    )
    req.on("error", reject)
    req.end()
  })
}

// New connections hash across the SO_REUSEPORT group; enough probes reach every worker.
async function cnSet(port, probes = 32) {
  const seen = new Set()
  for (let i = 0; i < probes; i++) {
    const r = await peerCn(port)
    assert.equal(r.status, 200)
    seen.add(r.cn)
  }
  return seen
}

async function startCluster() {
  const { certs, cleanup } = makeCerts()
  const port = await freePort()
  const child = spawn(process.execPath, [PRIMARY], {
    env: { ...process.env, NIFRA_CLUSTER_CFG: JSON.stringify({ port, certs }) },
    stdio: ["pipe", "pipe", "inherit"],
  })
  const lines = []
  const waiters = []
  readline.createInterface({ input: child.stdout }).on("line", (l) => {
    const msg = JSON.parse(l)
    const i = waiters.findIndex((w) => w.match(msg))
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg)
    else lines.push(msg)
  })
  const next = (match) =>
    new Promise((resolve, reject) => {
      const i = lines.findIndex(match)
      if (i >= 0) return resolve(lines.splice(i, 1)[0])
      const t = setTimeout(() => reject(new Error("cluster child timed out")), 40_000)
      waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) })
    })
  const ask = async (cmd) => {
    child.stdin.write(`${cmd}\n`)
    const reply = await next((m) => m.reply === cmd.split(" ")[0])
    assert.equal(reply.error, undefined, reply.error)
    return reply
  }
  await next((m) => m.ready === true)
  return {
    port,
    ask,
    stop: async () => {
      if (child.exitCode === null) {
        child.stdin.write("stop\n")
        await new Promise((r) => child.once("exit", r))
      }
      cleanup()
    },
  }
}

const OPTS = { skip: SKIP, timeout: 90_000 }

test("cluster: PEM Buffers survive the IPC hop and workers serve TLS", OPTS, async () => {
  const c = await startCluster()
  try {
    assert.deepEqual([...(await cnSet(c.port))], ["primary.test"])
  } finally {
    await c.stop()
  }
})

test(
  "cluster: reloadTls reaches every worker and concurrent reloads settle on one cert",
  OPTS,
  async () => {
    const c = await startCluster()
    try {
      await c.ask("reload rotated")
      assert.deepEqual([...(await cnSet(c.port))], ["rotated.test"])

      const raced = await c.ask("race")
      assert.deepEqual(raced.ok, [true, true])
      // The later call wins on every worker: no worker keeps the cert from the earlier one.
      assert.deepEqual([...(await cnSet(c.port))], ["primary.test"])
    } finally {
      await c.stop()
    }
  },
)

test("cluster: restart and crash respawn start workers on the reloaded cert", OPTS, async () => {
  const c = await startCluster()
  try {
    await c.ask("reload rotated")
    const before = (await c.ask("workers")).workers.map((w) => w.pid)

    const restarted = await c.ask("restart")
    const after = restarted.workers.map((w) => w.pid)
    assert.equal(after.length, 2)
    assert.equal(after.filter((p) => before.includes(p)).length, 0, "all workers replaced")
    assert.deepEqual([...(await cnSet(c.port))], ["rotated.test"])

    process.kill(after[0], "SIGKILL")
    let now = after
    for (let i = 0; i < 100 && (now.length !== 2 || now.includes(after[0])); i++) {
      await new Promise((r) => setTimeout(r, 100))
      now = (await c.ask("workers")).workers.map((w) => w.pid)
    }
    assert.ok(!now.includes(after[0]) && now.length === 2, "crashed worker was respawned")
    assert.deepEqual([...(await cnSet(c.port))], ["rotated.test"])
  } finally {
    await c.stop()
  }
})
