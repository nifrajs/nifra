import { createHmac } from "node:crypto"
import {
  createDurableEffectJournal,
  MemoryDurableEffectStore,
} from "@nifrajs/core/durable-execution"
import { contextStorage } from "../src/context-storage.ts"
import * as mw from "../src/index.ts"

const journal = () =>
  createDurableEffectJournal({ store: new MemoryDurableEffectStore(), allowMemoryStore: true })
export const secret = "s".repeat(32)
const encoded = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url")
const unsigned = `${encoded({ alg: "HS256", typ: "JWT" })}.${encoded({ sub: "u", exp: 4_000_000_000 })}`
export const token = `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`
export const cases = {
  contextStorage: () => contextStorage(),
  apiKey: () => mw.apiKey({ keys: ["good"], header: "x-key" }),
  appendTrailingSlash: () => mw.appendTrailingSlash(),
  basicAuth: () => mw.basicAuth({ username: "u", password: "p" }),
  bearer: () => mw.bearer({ verify: (t: string) => (t === "good" ? { id: 1 } : undefined) }),
  bodyLimit: () => mw.bodyLimit({ maxBytes: 8 }),
  cache: () => mw.cache({ store: new mw.MemoryResponseCache(), ttlMs: 60_000 }),
  cacheControl: () => mw.cacheControl("no-store"),
  combine: () => mw.combine(mw.cors(), mw.poweredBy()),
  compression: () => mw.compression(),
  cors: () => mw.cors({ origin: "https://other.test" }),
  csrf: () => mw.csrf({ secret }),
  durableCommand: () => mw.durableCommand({ journal: journal() }),
  etag: () => mw.etag(),
  healthcheck: () => mw.healthcheck(),
  idempotency: () => mw.idempotency({ store: new mw.MemoryIdempotencyStore() }),
  ipRestriction: () => mw.ipRestriction({ allow: ["1.1.1.1"], clientIp: () => "2.2.2.2" }),
  jwt: () => mw.jwt({ key: secret, algorithms: ["HS256"], header: "x-jwt" }),
  language: () => mw.language({ supported: ["en", "fr"], defaultLanguage: "en" }),
  logger: () => mw.logger({ log: () => {} }),
  methodOverride: () => mw.methodOverride(),
  openapi: () => mw.openapi(),
  poweredBy: () => mw.poweredBy(),
  prettyJson: () => mw.prettyJson(),
  problemDetails: () => mw.problemDetails(),
  rateLimit: () =>
    mw.rateLimit({ store: new mw.MemoryStore(), max: 2, windowMs: 60_000, key: () => "k" }),
  namedCombine: () => mw.namedCombine("pair", mw.cors(), mw.poweredBy()),
  rateLimitTiers: () =>
    mw.rateLimitTiers({
      store: new mw.MemoryStore(),
      key: () => "k",
      tiers: [{ prefix: "/x", max: 2, windowMs: 60_000 }],
    }),
  responseCache: () => mw.responseCache({ store: new mw.MemoryResponseCache(), ttlMs: 60_000 }),
  requestId: () => mw.requestId(),
  securityHeaders: () => mw.securityHeaders(),
  timing: () => mw.timing(),
  trimTrailingSlash: () => mw.trimTrailingSlash(),
} satisfies Record<string, () => unknown>
