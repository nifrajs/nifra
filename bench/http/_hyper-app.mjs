// Plain JS: hyper ships as source in its repository, and that source does not pass this repo's
// compiler options, so nothing here may pull it into the typecheck.
import { Hyper, MINIMAL_SECURITY } from "hyper-framework/packages/core/src/index.ts"
import * as v from "valibot"

export const serveHyper = (port) =>
  // MINIMAL_SECURITY: no other row sends security headers, and hyper's own benchmark uses it.
  new Hyper({ security: MINIMAL_SECURITY })
    .get("/", () => ({ hello: "world" }))
    .get("/users/:id", ({ params }) => ({ id: params.id }))
    .get("/search", { query: v.object({ q: v.string(), limit: v.string() }) }, ({ query }) => ({
      q: query.q,
      limit: query.limit,
    }))
    .post("/users", { body: v.object({ name: v.string(), age: v.number() }) }, ({ body }) => ({
      id: "1",
      name: body.name,
    }))
    // Every address, as Bun.serve and the other rows do; hyper's default is localhost only.
    .listen({ port, hostname: "0.0.0.0" })
