// The body-hash response write alone: same headers and body shape as the two lanes, no framework.
import { createServer } from "node:http"
const variant = process.argv[2]
const orders = Array.from({ length: 10 }, (_, i) => ({ id: `ord_${i}`, sku: "SKU-1", qty: 2, total: 1999 + i, status: "open", createdAt: "2026-01-01T00:00:00.000Z" }))
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(16) }
const sec = { "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", vary: "Origin", "access-control-allow-origin": "https://app.example.com", "access-control-allow-credentials": "true", "x-request-id": "d2b5586c-b04e-4a70-b696-272aa366cbdd" }
createServer((req, res) => {
  const body = JSON.stringify({ orders })
  const x = hash(body)
  const headers = variant === "fastify"
    ? { "content-type": "application/json; charset=utf-8", ...sec, "x-body-hash": x, "content-length": "" + Buffer.byteLength(body) }
    : { ...sec, "content-type": "application/json", "x-body-hash": x, "content-length": "" + Buffer.byteLength(body) }
  res.writeHead(200, headers)
  if (variant === "latin1") res.end(body, "latin1")
  else if (variant === "buffer") res.end(Buffer.from(body))
  else res.end(body)
}).listen(3000)
