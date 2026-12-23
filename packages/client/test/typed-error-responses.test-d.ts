/**
 * A response a handler or hook returns reaches the client typed, whichever helper built it, and a
 * body that contradicts the route's declared schema for that status does not compile.
 */
import { inProcessClient, type Treaty } from "@nifrajs/client"
import { type StandardSchemaV1, server, status } from "@nifrajs/core"
import { defineContract, implement } from "@nifrajs/core/contract"
import type { Equal, Expect } from "@nifrajs/test-utils"

type Call<P> = Awaited<P>
type OkData<R> = Extract<R, { ok: true }> extends { data: infer D } ? D : never
type At<R, S extends number> = Extract<R, { status: S }> extends { data: infer D } ? D : never

declare const flag: boolean
declare const code: number
declare const init: ResponseInit

// --- c.json carries status and body, through every init spelling ---
const json = server()
  .get("/number", (c) => (flag ? c.json({ code: "nf", at: new Date() }, 404) : c.json({ ok: 1 })))
  .get("/init", (c) =>
    flag ? c.json({ code: "nf" }, { status: 409 }) : c.json({ ok: 1 }, { headers: {} }),
  )
  .get("/mixed", (c) => (flag ? c.json({ code: "nf" }, 404) : { ok: 1 }))
  .get("/dynamic", (c) => c.json({ ok: 1 }, code))
  .get("/wide", (c) => c.json({ ok: 1 }, init))
  .get("/text", (c) => (flag ? c.text("missing", 404) : c.text("fine")))
declare const jsonApi: Treaty<typeof json>

type Num = Call<ReturnType<typeof jsonApi.number.get>>
export type _NumOk = Expect<Equal<OkData<Num>, { ok: number }>>
export type _Num404 = Expect<Equal<At<Num, 404>, { code: string; at: string }>>
type Init = Call<ReturnType<typeof jsonApi.init.get>>
export type _InitOk = Expect<Equal<OkData<Init>, { ok: number }>>
export type _Init409 = Expect<Equal<At<Init, 409>, { code: string }>>
type Mixed = Call<ReturnType<typeof jsonApi.mixed.get>>
export type _MixedOk = Expect<Equal<OkData<Mixed>, { ok: number }>>
export type _Mixed404 = Expect<Equal<At<Mixed, 404>, { code: string }>>
export type _Dynamic = Expect<
  Equal<OkData<Call<ReturnType<typeof jsonApi.dynamic.get>>>, { ok: number }>
>
export type _Wide = Expect<Equal<OkData<Call<ReturnType<typeof jsonApi.wide.get>>>, { ok: number }>>
// A text body that parses as JSON arrives parsed, so the client cannot promise a string.
export type _Text = Expect<Equal<OkData<Call<ReturnType<typeof jsonApi.text.get>>>, unknown>>

// --- hooks that reply with c.json reach the routes they guard ---
const derived = server()
  .derive((c) => (flag ? c.json({ code: "auth" }, 401) : { user: "u" }))
  .get("/x", () => ({ ok: 1 }))
const before = server()
  .beforeHandle((c) => (flag ? c.json({ code: "auth" }, 401) : undefined))
  .get("/x", () => ({ ok: 1 }))
const grouped = server()
  .merge(derived)
  .group("/g", (g) => g.get("/y", () => ({ ok: 1 })))
export type _Derived = Expect<
  Equal<At<Call<ReturnType<Treaty<typeof derived>["x"]["get"]>>, 401>, { code: string }>
>
export type _Before = Expect<
  Equal<At<Call<ReturnType<Treaty<typeof before>["x"]["get"]>>, 401>, { code: string }>
>
export type _Merged = Expect<
  Equal<At<Call<ReturnType<Treaty<typeof grouped>["x"]["get"]>>, 401>, { code: string }>
>
const local = inProcessClient(json).mixed.get()
export type _InProcess = Expect<Equal<At<Call<typeof local>, 404>, { code: string }>>

// --- declared schemas hold the returned bodies to their shape ---
declare const notFound: StandardSchemaV1<unknown, { code: "not_found"; tags: string[] }>
declare const item: StandardSchemaV1<unknown, { id: string }>
const errors = { errors: { 404: notFound } }
const both = { response: item, errors: { 404: notFound } }
const good = { code: "not_found" as const, tags: ["a"] }

export const accepted = server()
  .get("/status", errors, () => (flag ? status(404, { code: "not_found", tags: ["a"] }) : { a: 1 }))
  .get("/json", errors, (c) =>
    flag ? c.json({ code: "not_found", tags: [] }, 404) : c.json({ a: 1 }),
  )
  .get("/ref", errors, async () => status(404, good))
  .get("/undeclared", errors, (c) => (flag ? status(500, { any: 1 }) : c.text("x", 503)))
  .get("/dynamic", errors, (c) => (flag ? status(code, { any: 1 }) : c.json({ any: 1 }, code)))
  .get("/plain", errors, () => "text")
  .get("/nothing", errors, () => undefined)
  .get("/raw", errors, () => new Response("x"))
  .get("/both", both, (c) => (flag ? status(404, good) : c.json({ id: "1" })))
  .get("/both-plain", both, () => ({ id: "1" }))

// @ts-expect-error 404 declares a string literal code
server().get("/a", errors, () => status(404, { code: 1, tags: [] }))
// @ts-expect-error 404 declares a body
server().get("/b", errors, () => status(404))
// @ts-expect-error c.json is held to the same schema
server().get("/c", errors, (c) => c.json({ code: 1 }, 404))
// @ts-expect-error through an init object too
server().get("/d", errors, (c) => c.json({ code: 1 }, { status: 404 }))
// @ts-expect-error a text body is not the declared object
server().get("/e", errors, (c) => c.text("nope", 404))
// @ts-expect-error one bad branch is enough
server().get("/f", errors, () => (flag ? { a: 1 } : status(404, { code: "other", tags: [] })))
// @ts-expect-error async handlers are checked
server().post("/g", errors, async () => status(404, { code: 1, tags: [] }))
// @ts-expect-error a 200 built by status() is held to `response`
server().get("/h", both, () => status(200, { id: 1 }))
// @ts-expect-error and one built by c.json
server().get("/i", both, (c) => c.json({ id: 1 }))

const contract = defineContract({
  get: { method: "GET", path: "/x", responses: { 404: { description: "none", schema: notFound } } },
  full: {
    method: "GET",
    path: "/y",
    response: item,
    responses: { 404: { description: "none", schema: notFound } },
  },
})
// Declared statuses reach the client even from a handler that never spells them.
const declaredOnly = inProcessClient(
  implement(contract, { get: () => ({}), full: () => ({ id: "1" }) }),
).x.get()
export type _DeclaredOnly = Expect<
  Equal<At<Call<typeof declaredOnly>, 404>, { code: "not_found"; tags: string[] }>
>
export const implemented = implement(contract, {
  get: () => status(404, good),
  full: (c) => (flag ? status(404, good) : c.json({ id: "1" })),
})
const contractApi = inProcessClient(implemented).x.get()
export type _Contract404 = Expect<
  Equal<At<Call<typeof contractApi>, 404>, { code: "not_found"; tags: string[] }>
>
implement(contract, {
  // @ts-expect-error contract handlers are held to the same schema
  get: () => status(404, { code: 1, tags: [] }),
  full: () => ({ id: "1" }),
})

// A quoted status key names the same status as a numeric one.
const quoted = defineContract({
  get: {
    method: "GET",
    path: "/q",
    responses: { "409": { description: "none", schema: notFound } },
  },
})
const quotedCall = inProcessClient(implement(quoted, { get: () => ({}) })).q.get()
export type _Quoted409 = Expect<
  Equal<At<Call<typeof quotedCall>, 409>, { code: "not_found"; tags: string[] }>
>

// The same check through `group` and a route plugin chain.
server().group("/g", (g) =>
  // @ts-expect-error grouped routes are checked
  g.get("/a", errors, () => status(404, { code: 1, tags: [] })),
)
