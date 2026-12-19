import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { ENGINE2_AVAILABLE, TARGET_ENGINE } from "./helpers/targets.mjs"

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

test(
  "serveCluster spawns 2 SO_REUSEPORT workers, serves traffic, and stops cleanly",
  { skip: TARGET_ENGINE !== "v2" || !ENGINE2_AVAILABLE, timeout: 10_000 },
  async () => {
    const port = await pickFreePort()
    const coreServerUrl = import.meta.resolve("@nifrajs/core/server")
    const clusterUrl = new URL("../dist/cluster.js", import.meta.url).href
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "nifra-cluster-test-"))
    const scriptPath = path.join(tmpDir, "cluster-entry.mjs")

    const script = `
import assert from "node:assert/strict"
import { server as createApp } from ${JSON.stringify(coreServerUrl)}
import { serveCluster } from ${JSON.stringify(clusterUrl)}

const node = await serveCluster(
  () => createApp().get("/pid", () => ({ pid: process.pid })),
  { port: ${port}, hostname: "127.0.0.1", workers: 2 },
)
if (node.role === "primary") {
  try {
    assert.equal(node.workers().length, 2)
    const res = await fetch("http://127.0.0.1:${port}/pid")
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(typeof body.pid, "number")
    assert.notEqual(body.pid, process.pid)
  } finally {
    await node.stop({ drainMs: 500 })
  }
  console.log("CLUSTER_OK")
}
`
    writeFileSync(scriptPath, script, "utf8")
    try {
      const out = await new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          [scriptPath],
          { env: process.env, timeout: 10_000 },
          (err, stdout, stderr) => {
            if (err) reject(new Error(`${err.message}\n${stderr}`))
            else resolve(stdout.trim())
          },
        )
      })
      assert.equal(out, "CLUSTER_OK")
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  },
)
