// Plain JS for the reason bench/http/_hyper-app.mjs gives: hyper's source must stay out of the
// typecheck.
import { coerce, Hyper, MINIMAL_SECURITY } from "hyper-framework/packages/core/src/index.ts"
import * as v from "valibot"

// Set by hand, as every other row does. `onResponse` is hyper's hook for headers on every response.
const headers = {
  name: "bench-headers",
  request: {
    onResponse({ req, res }) {
      res.headers.set("x-content-type-options", "nosniff")
      res.headers.set("x-frame-options", "DENY")
      res.headers.set("referrer-policy", "no-referrer")
      res.headers.set("vary", "Origin")
      res.headers.set("access-control-allow-origin", "https://app.example.com")
      res.headers.set("access-control-allow-credentials", "true")
      res.headers.set("x-request-id", req.headers.get("x-request-id") ?? crypto.randomUUID())
    },
  },
}

const auth = ({ req, ctx, next }) => {
  const header = req.headers.get("authorization")
  if (header === null || !header.startsWith("Bearer ") || header.length < 24) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 })
  }
  ctx.userId = header.slice(7, 19)
  ctx.theme = new Bun.CookieMap(req.headers.get("cookie") ?? "").get("theme") ?? "light"
  return next()
}

// Buffer, hash and rewrap, the way hyper's own etag middleware reads a body.
const bodyHash =
  (hash) =>
  async ({ next }) => {
    const response = coerce(await next(), false)
    const body = new Uint8Array(await response.arrayBuffer())
    const annotated = new Response(body, { status: response.status, headers: response.headers })
    annotated.headers.set("x-body-hash", hash(body))
    return annotated
  }

export function serveHyper(port, orders, hash) {
  const app = new Hyper({ security: MINIMAL_SECURITY }).use(headers)
  if (hash !== undefined) app.use(bodyHash(hash))
  app
    .use(auth)
    .get("/api/orders", { query: v.object({ limit: v.string() }) }, ({ query, ctx }) => ({
      user: ctx.userId,
      theme: ctx.theme,
      orders: orders.slice(0, Number(query.limit) || 10),
      total: orders.length,
    }))
    .post(
      "/api/orders",
      { body: v.object({ sku: v.string(), qty: v.number(), note: v.string() }) },
      ({ body, ctx }) => ({
        ok: true,
        id: "ord_new",
        sku: body.sku,
        qty: body.qty,
        by: ctx.userId,
      }),
    )
    // Every address, as the other rows listen; hyper's default is localhost only.
    .listen({ port, hostname: "0.0.0.0" })
}
