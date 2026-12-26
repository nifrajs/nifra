/** The Elysia apps every runtime serves; only the adapter in `options` differs. */
import { Elysia, ElysiaStatus, t } from "elysia"
import { price } from "../blood/price.ts"
import { hash } from "../http-realworld/body-hash.ts"

type Options = ConstructorParameters<typeof Elysia>[0]

const ORDERS = Array.from({ length: 25 }, (_, i) => ({
  id: `ord_${1000 + i}`,
  sku: `SKU-${i % 7}`,
  qty: (i % 5) + 1,
  pricePaise: 49900 + i * 1375,
  status: i % 3 === 0 ? "shipped" : "pending",
  placedAt: "2026-06-01T10:00:00.000Z",
}))

// `t.Integer` fails the ahead-of-time build in this Elysia release; `multipleOf: 1` is the same check.
export const quoteApp = (options?: Options) =>
  new Elysia(options).post(
    "/quote",
    {
      body: t.Object({
        lines: t.Array(
          t.Object({
            cents: t.Number({ minimum: 0, maximum: 100_000_000, multipleOf: 1 }),
            qty: t.Number({ minimum: 1, maximum: 10_000, multipleOf: 1 }),
          }),
          { maxItems: 500 },
        ),
      }),
    },
    ({ body }) => price(body),
  )

export const httpApp = (options?: Options) =>
  new Elysia(options)
    .get("/", () => ({ hello: "world" }))
    .get("/users/:id", ({ params }) => ({ id: params.id }))
    .get(
      "/search",
      {
        query: t.Object({ q: t.String(), limit: t.String() }),
      },
      ({ query }) => ({ q: query.q, limit: query.limit }),
    )
    // Elysia's idiomatic validation: TypeBox, compiled to a fast check.
    .post(
      "/users",
      {
        body: t.Object({ name: t.String(), age: t.Number() }),
      },
      ({ body }) => ({ id: "1", name: body.name }),
    )

export const realworldApp = (options?: Options) =>
  new Elysia(options)
    .onAfterHandle(({ set, request }) => {
      set.headers["x-content-type-options"] = "nosniff"
      set.headers["x-frame-options"] = "DENY"
      set.headers["referrer-policy"] = "no-referrer"
      set.headers.vary = "Origin"
      set.headers["access-control-allow-origin"] = "https://app.example.com"
      set.headers["access-control-allow-credentials"] = "true"
      set.headers["x-request-id"] = request.headers.get("x-request-id") ?? crypto.randomUUID()
    })
    .derive(({ request, cookie, status }) => {
      const auth = request.headers.get("authorization")
      if (auth === null || !auth.startsWith("Bearer ") || auth.length < 24) {
        return status(401, { ok: false, error: "unauthorized" }) as never
      }
      return { userId: auth.slice(7, 19), theme: cookie.theme?.value ?? "light" }
    })
    .get("/api/orders", { query: t.Object({ limit: t.String() }) }, ({ query, userId, theme }) => ({
      user: userId,
      theme,
      orders: ORDERS.slice(0, Number(query.limit) || 10),
      total: ORDERS.length,
    }))
    .post(
      "/api/orders",
      { body: t.Object({ sku: t.String(), qty: t.Number(), note: t.String() }) },
      ({ body, userId }) => ({ ok: true, id: "ord_new", sku: body.sku, qty: body.qty, by: userId }),
    )

export const realworldBodyApp = (options?: Options) =>
  new Elysia(options)
    .onAfterHandle(({ set, request }) => {
      set.headers["x-content-type-options"] = "nosniff"
      set.headers["x-frame-options"] = "DENY"
      set.headers["referrer-policy"] = "no-referrer"
      set.headers.vary = "Origin"
      set.headers["access-control-allow-origin"] = "https://app.example.com"
      set.headers["access-control-allow-credentials"] = "true"
      set.headers["x-request-id"] = request.headers.get("x-request-id") ?? crypto.randomUUID()
    })
    // Elysia's body-observing tier: mapResponse replaces the framework's own serialization - the
    // plugin serializes the value itself (how Elysia's compression/etag plugins work).
    .mapResponse(({ responseValue: response, set }) => {
      // A `status()` rejection keeps its code; Elysia 2 runs this hook for it too.
      if (response instanceof Response || response instanceof ElysiaStatus) return undefined
      const text = typeof response === "string" ? response : JSON.stringify(response)
      set.headers["x-body-hash"] = hash(text)
      return new Response(text, {
        headers: {
          "content-type": typeof response === "string" ? "text/plain" : "application/json",
        },
      })
    })
    .derive(({ request, cookie, status }) => {
      const auth = request.headers.get("authorization")
      if (auth === null || !auth.startsWith("Bearer ") || auth.length < 24) {
        return status(401, { ok: false, error: "unauthorized" }) as never
      }
      return { userId: auth.slice(7, 19), theme: cookie.theme?.value ?? "light" }
    })
    .get("/api/orders", { query: t.Object({ limit: t.String() }) }, ({ query, userId, theme }) => ({
      user: userId,
      theme,
      orders: ORDERS.slice(0, Number(query.limit) || 10),
      total: ORDERS.length,
    }))
    .post(
      "/api/orders",
      { body: t.Object({ sku: t.String(), qty: t.Number(), note: t.String() }) },
      ({ body, userId }) => ({ ok: true, id: "ord_new", sku: body.sku, qty: body.qty, by: userId }),
    )
