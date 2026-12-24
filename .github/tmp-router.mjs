// Temporary: nifra's router before and after, against memoirist and Hono's RegExpRouter.
import FindUnused from "../node_modules/.bun/find-my-way@9.7.0/node_modules/find-my-way/index.js"
import { RegExpRouter } from "../node_modules/.bun/hono@4.13.26/node_modules/hono/dist/router/reg-exp-router/index.js"
import memoiristModule from "../node_modules/.bun/memoirist@1.2.4/node_modules/memoirist/dist/index.mjs"
import { Router as Before } from "../packages/kit/dist/router/router-base.js"
import { Router as Walk } from "../packages/kit/dist/router/router-walk.js"
import { Router as Radix } from "../packages/kit/dist/router/router-radix.js"
import { Router as After } from "../packages/kit/dist/router/router.js"

const Memoirist = memoiristModule.default ?? memoiristModule.Memoirist ?? memoiristModule
const [which, scenario] = globalThis.Deno?.args ?? process.argv.slice(2)
const table = [
  "/", "/health", "/search", "/login", "/logout", "/me", "/users", "/users/:id",
  "/users/:id/posts", "/users/:id/posts/:postId", "/posts", "/posts/:slug",
  "/posts/:slug/comments", "/orgs", "/orgs/:orgId", "/orgs/:orgId/members",
  "/orgs/:orgId/members/:userId", "/projects/:projectId", "/projects/:projectId/tasks/:taskId",
  "/tags/:tag", "/keys/:key", "/files/*", "/api/v1/status", "/api/v1/metrics",
]
const nifra = (Router) => () => {
  const r = new Router()
  for (const p of table) r.add("GET", p.replace("*", "*path"), p)
  return (path) => r.find("GET", path).params
}
const make = {
  before: nifra(Before),
  walk: nifra(Walk),
  radix: nifra(Radix),
  after: nifra(After),
  // The new router with its cache held off.
  direct: () => {
    const r = new After()
    r.cacheRest = Number.POSITIVE_INFINITY
    for (const p of table) r.add("GET", p.replace("*", "*path"), p)
    return (path) => r.find("GET", path).params
  },
  memoirist: () => {
    const r = new Memoirist()
    for (const p of table) r.add("GET", p, p)
    return (path) => r.find("GET", path).params
  },
  hono: () => {
    const r = new RegExpRouter()
    for (const p of table) r.add("GET", p, p)
    return (path) => {
      const [[hit], stash] = r.match("GET", path)
      const params = {}
      for (const name in hit[1]) params[name] = stash[hit[1][name]]
      return params
    }
  },
}
const shapes = {
  static: () => "/api/v1/status",
  "one param, same paths": (i) => `/users/${i % 10}`,
  "three routes, same paths": (i) =>
    [`/users/${i % 10}`, `/posts/hello-${i % 10}`, `/orgs/7/members/${i % 10}`][i % 3],
  "three routes, new paths": (i) =>
    [`/users/${i}`, `/posts/hello-${i}`, `/orgs/7/members/${i}`][i % 3],
  "30% repeated, 70% new": (i) => (i % 10 < 3 ? `/users/${i % 3}` : `/users/${i}`),
  "70% repeated, 30% new": (i) => (i % 10 < 7 ? `/users/${i % 7}` : `/users/${i}`),
}
const count = scenario.includes("new") ? 100_000 : 30
const urls = Array.from({ length: count }, (_, i) => `http://127.0.0.1:3000${shapes[scenario](i)}`)
const find = make[which]()
const ring = new Array(1024)
const samples = []
let at = 0
for (let round = 0; round < 25; round++) {
  const n = 200_000
  const t = performance.now()
  for (let i = 0; i < n; i++) {
    const u = urls[at]
    at = at + 1 === count ? 0 : at + 1
    ring[i & 1023] = find(u.slice(21))
  }
  samples.push(((performance.now() - t) / n) * 1e6)
}
if (ring[0] === undefined || FindUnused === undefined) throw new Error("no match")
console.log(samples.sort((a, b) => a - b)[12].toFixed(1))
