/** Every middleware type-checks on both servers. `bun run typecheck` compiles this. */

import type { Context } from "@nifrajs/core/server"
import { server as coreServer } from "@nifrajs/core/server"
import { server as edgeServer } from "../../edge/src/full.ts"
import { getContext, tryGetContext } from "../src/context-storage.ts"
import * as mw from "../src/index.ts"
import { cases } from "./middleware-cases.ts"

export const apiKey = () => [
  coreServer()
    .use(cases.apiKey())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.apiKey())
    .get("/x", (c) => c.req.url),
]
export const appendTrailingSlash = () => [
  coreServer()
    .use(cases.appendTrailingSlash())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.appendTrailingSlash())
    .get("/x", (c) => c.req.url),
]
export const basicAuth = () => [
  coreServer()
    .use(cases.basicAuth())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.basicAuth())
    .get("/x", (c) => c.req.url),
]
export const bearer = () => [
  coreServer()
    .use(cases.bearer())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.bearer())
    .get("/x", (c) => c.req.url),
]
export const bodyLimit = () => [
  coreServer()
    .use(cases.bodyLimit())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.bodyLimit())
    .get("/x", (c) => c.req.url),
]
export const cache = () => [
  coreServer()
    .use(cases.cache())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.cache())
    .get("/x", (c) => c.req.url),
]
export const cacheControl = () => [
  coreServer()
    .use(cases.cacheControl())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.cacheControl())
    .get("/x", (c) => c.req.url),
]
export const combine = () => [
  coreServer()
    .use(cases.combine())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.combine())
    .get("/x", (c) => c.req.url),
]
export const compression = () => [
  coreServer()
    .use(cases.compression())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.compression())
    .get("/x", (c) => c.req.url),
]
export const cors = () => [
  coreServer()
    .use(cases.cors())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.cors())
    .get("/x", (c) => c.req.url),
]
export const csrf = () => [
  coreServer()
    .use(cases.csrf())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.csrf())
    .get("/x", (c) => c.req.url),
]
export const durableCommand = () => [
  coreServer()
    .use(cases.durableCommand())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.durableCommand())
    .get("/x", (c) => c.req.url),
]
export const etag = () => [
  coreServer()
    .use(cases.etag())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.etag())
    .get("/x", (c) => c.req.url),
]
export const healthcheck = () => [
  coreServer()
    .use(cases.healthcheck())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.healthcheck())
    .get("/x", (c) => c.req.url),
]
export const idempotency = () => [
  coreServer()
    .use(cases.idempotency())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.idempotency())
    .get("/x", (c) => c.req.url),
]
export const ipRestriction = () => [
  coreServer()
    .use(cases.ipRestriction())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.ipRestriction())
    .get("/x", (c) => c.req.url),
]
export const jwt = () => [
  coreServer()
    .use(cases.jwt())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.jwt())
    .get("/x", (c) => c.req.url),
]
export const language = () => [
  coreServer()
    .use(cases.language())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.language())
    .get("/x", (c) => c.req.url),
]
export const logger = () => [
  coreServer()
    .use(cases.logger())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.logger())
    .get("/x", (c) => c.req.url),
]
export const methodOverride = () => [
  coreServer()
    .use(cases.methodOverride())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.methodOverride())
    .get("/x", (c) => c.req.url),
]
export const openapi = () => [
  coreServer()
    .use(cases.openapi())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.openapi())
    .get("/x", (c) => c.req.url),
]
export const poweredBy = () => [
  coreServer()
    .use(cases.poweredBy())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.poweredBy())
    .get("/x", (c) => c.req.url),
]
export const prettyJson = () => [
  coreServer()
    .use(cases.prettyJson())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.prettyJson())
    .get("/x", (c) => c.req.url),
]
export const problemDetails = () => [
  coreServer()
    .use(cases.problemDetails())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.problemDetails())
    .get("/x", (c) => c.req.url),
]
export const rateLimit = () => [
  coreServer()
    .use(cases.rateLimit())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.rateLimit())
    .get("/x", (c) => c.req.url),
]
export const namedCombine = () => [
  coreServer()
    .use(cases.namedCombine())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.namedCombine())
    .get("/x", (c) => c.req.url),
]
export const rateLimitTiers = () => [
  coreServer()
    .use(cases.rateLimitTiers())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.rateLimitTiers())
    .get("/x", (c) => c.req.url),
]
export const responseCache = () => [
  coreServer()
    .use(cases.responseCache())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.responseCache())
    .get("/x", (c) => c.req.url),
]
export const requestId = () => [
  coreServer()
    .use(cases.requestId())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.requestId())
    .get("/x", (c) => c.req.url),
]
export const securityHeaders = () => [
  coreServer()
    .use(cases.securityHeaders())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.securityHeaders())
    .get("/x", (c) => c.req.url),
]
export const timing = () => [
  coreServer()
    .use(cases.timing())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.timing())
    .get("/x", (c) => c.req.url),
]
export const trimTrailingSlash = () => [
  coreServer()
    .use(cases.trimTrailingSlash())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.trimTrailingSlash())
    .get("/x", (c) => c.req.url),
]
export const contextStorage = () => [
  coreServer()
    .use(cases.contextStorage())
    .get("/x", (c) => c.req.url),
  edgeServer()
    .use(cases.contextStorage())
    .get("/x", (c) => c.req.url),
]

const coreOnly = { beforeHandle: (c: Context) => c.json({}) }
export const coreOnlyBundle = () => [
  coreServer().use(mw.combine(coreOnly)),
  // @ts-expect-error a bundle holding a core-only member is not portable
  edgeServer().use(mw.combine(coreOnly)),
  // @ts-expect-error nor is a named one
  edgeServer().use(mw.namedCombine("core-only", coreOnly)),
]

/** The accessors' default promises only what both servers provide. */
export const accessorDefault = () => {
  // @ts-expect-error core's reply helpers are not on every server's context
  getContext().json({})
  // @ts-expect-error nor is its response builder
  const set = tryGetContext()?.set
  return [set, getContext<Context>().json({}), getContext().request, getContext().header("x")]
}
