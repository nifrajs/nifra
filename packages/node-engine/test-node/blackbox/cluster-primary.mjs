// Cluster primary used by cluster-tls.test.mjs. Workers re-run this same file, so the config
// travels in the environment and the primary is driven by one command per stdin line.
import cluster from "node:cluster"
import readline from "node:readline"
import { serveCluster } from "../../src/cluster.ts"

const cfg = JSON.parse(process.env.NIFRA_CLUSTER_CFG)
const pair = (name) => ({
  cert: Buffer.from(cfg.certs[name].cert, "base64").toString(),
  key: Buffer.from(cfg.certs[name].key, "base64").toString(),
})
const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`)

const handle = { fetch: () => new Response("ok") }
const node = await serveCluster(() => handle, {
  port: cfg.port,
  hostname: "127.0.0.1",
  workers: 2,
  tls: pair("primary"),
  onWorkerEvent: (ev) => out({ event: ev.type, id: ev.id, pid: ev.pid }),
})

if (cluster.isPrimary) {
  out({ ready: true })
  const rl = readline.createInterface({ input: process.stdin })
  rl.on("line", async (line) => {
    const [cmd, arg] = line.trim().split(" ")
    try {
      if (cmd === "workers") out({ reply: cmd, workers: node.workers() })
      else if (cmd === "reload") {
        await node.reloadTls(pair(arg))
        out({ reply: cmd })
      } else if (cmd === "race") {
        const settled = await Promise.allSettled([
          node.reloadTls(pair("rotated")),
          node.reloadTls(pair("primary")),
        ])
        out({ reply: cmd, ok: settled.map((s) => s.status === "fulfilled") })
      } else if (cmd === "restart") {
        await node.restart({ drainMs: 500 })
        out({ reply: cmd, workers: node.workers() })
      } else if (cmd === "stop") {
        await node.stop({ drainMs: 500 })
        out({ reply: cmd })
        process.exit(0)
      }
    } catch (e) {
      out({ reply: cmd, error: e instanceof Error ? e.message : String(e) })
    }
  })
}
