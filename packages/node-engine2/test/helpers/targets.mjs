import { existsSync } from "node:fs"
import { createConnection } from "node:net"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { serve as serveNode } from "@nifrajs/node"
import { serve as serveV1 } from "../../../node-engine/dist/index.js"
import { serve as serveV2 } from "../../dist/index.js"

export const LOCAL_SETTINGS = { port: 0, hostname: "127.0.0.1" }

export const TARGET_ENGINE = process.env.NIFRA_TEST_ENGINE ?? "v1"

const here = dirname(fileURLToPath(import.meta.url))
const ENGINE2_LIBRARY =
  process.platform === "darwin" ? "libnifra_napi2.dylib" : "libnifra_napi2.so"
const ENGINE2_BUILT = ["release", "debug"].some((profile) =>
  existsSync(join(here, "../../../../native/nifra-engine2/target", profile, ENGINE2_LIBRARY)),
)

export const ENGINE2_AVAILABLE = process.env.NIFRA_RUST_ENGINE2_PATH !== undefined || ENGINE2_BUILT

export const HAS_NATIVE_ENGINE =
  TARGET_ENGINE === "v2" ? ENGINE2_AVAILABLE : process.env.NIFRA_RUST_ENGINE_PATH !== undefined

// A missing addon skips locally but must never pass silently in CI.
if (!HAS_NATIVE_ENGINE && process.env.CI !== undefined) {
  throw new Error(
    `native engine (${TARGET_ENGINE}) is not built; refusing to skip its tests in CI`,
  )
}

export const NATIVE_TEST_OPTS = {
  skip: !HAS_NATIVE_ENGINE,
  timeout: 10_000,
}

export const serveEngine = TARGET_ENGINE === "v2" ? serveV2 : serveV1
export { serveNode }

/** Sends a raw HTTP/1.1 byte payload over TCP and collects the full response until close or idle. */
export function sendRaw(port, payload, { endAfterWrite = true, timeoutMs = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, LOCAL_SETTINGS.hostname)
    const chunks = []
    socket.on("error", (err) => {
      if (chunks.length > 0 && err.code === "ECONNRESET") {
        resolve(Buffer.concat(chunks).toString("latin1"))
        return
      }
      reject(err)
    })
    socket.setTimeout(timeoutMs, () => {
      socket.destroy()
      resolve(Buffer.concat(chunks).toString("latin1"))
    })
    socket.on("data", (chunk) => chunks.push(chunk))
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("latin1")))
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("latin1")))
    socket.on("connect", () => {
      if (endAfterWrite) socket.end(payload)
      else socket.write(payload)
    })
  })
}

/** Splits a raw HTTP/1.1 response into status line, lowercase header map, and body. */
export function parseRawResponse(raw) {
  const split = raw.indexOf("\r\n\r\n")
  if (split === -1) return { statusLine: raw, status: 0, headers: {}, body: "" }
  const head = raw.slice(0, split)
  const body = raw.slice(split + 4)
  const lines = head.split("\r\n")
  const statusLine = lines[0] ?? ""
  const status = Number.parseInt(statusLine.split(" ")[1] ?? "0", 10)
  const headers = {}
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(":")
    if (colon === -1) continue
    const key = lines[i].slice(0, colon).trim().toLowerCase()
    const val = lines[i].slice(colon + 1).trim()
    headers[key] = val
  }
  return { statusLine, status, headers, body }
}
