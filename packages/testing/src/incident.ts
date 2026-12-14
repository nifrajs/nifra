/**
 * Turn a failed request into a committed regression test - the one thing a generic error tracker
 * (Sentry, PostHog) can't do, because it needs the framework's contract + in-process replay. Capture
 * the request + observed response, replay it against the CURRENT app, and assert the response contract
 * (status, optionally shape) still reproduces. This does NOT replace error tracking or store incidents
 * - it converts one into a permanent test.
 *
 * Two surfaces, deliberately separate on the PII axis:
 *   - `replayIncident` / `assertIncidentReplays` run in memory against the REAL captured inputs - nothing
 *     is written, so reproduction is exact and there is no leak surface.
 *   - `generateRegressionTest` emits a file you commit, so it redacts request values BY DEFAULT and
 *     bannered a sanitize step: a committed fixture must never carry raw PII/secrets.
 */

import type { AppLike } from "./session.ts"

export interface CapturedRequestInput {
  readonly method?: string
  readonly path: string
  readonly query?: Record<string, string>
  readonly queryPairs?: readonly (readonly [string, string])[]
  readonly headers?: Record<string, string>
  readonly body?: unknown
  readonly bodyEncoding?: "text"
}

export interface CapturedRequest {
  readonly method: string
  readonly path: string
  /** The query by name; a repeated name keeps its last value. */
  readonly query?: Record<string, string>
  /** Every query pair in order, present when `query` cannot rebuild it. Replay prefers it. */
  readonly queryPairs?: readonly (readonly [string, string])[]
  readonly headers?: Record<string, string>
  readonly body?: unknown
  /** `"text"`: `body` is the request text as sent, and replay sends it verbatim. Absent: JSON. */
  readonly bodyEncoding?: "text"
}

export interface IncidentCapsule {
  readonly id: string
  readonly capturedAt: string
  readonly request: CapturedRequest
  readonly response: { readonly status: number; readonly bodyShape?: unknown }
  readonly note?: string
}

export interface CaptureIncidentOptions {
  readonly id?: string
  readonly capturedAt?: string
  /** Header names to keep on the capsule (lowercased match). Default: only `content-type`. */
  readonly headerAllowList?: readonly string[]
  readonly note?: string
}

export interface IncidentReplayResult {
  readonly reproduced: boolean
  readonly status: number
  readonly expectedStatus: number
  readonly statusMatches: boolean
  /** null when shape was not checked. */
  readonly shapeMatches: boolean | null
}

const DEFAULT_ORIGIN = "http://nifra.internal"
const DEFAULT_HEADER_ALLOW = ["content-type"]

function newId(): string {
  return `inc_${globalThis.crypto.randomUUID()}`
}

/** A stable structural fingerprint: keys + value *types*, not values. Used for the optional shape check. */
export function shapeOf(value: unknown): unknown {
  if (value === null) return "null"
  if (Array.isArray(value)) return value.length === 0 ? "[]" : [shapeOf(value[0])]
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      out[key] = shapeOf(Reflect.get(value, key))
    }
    return out
  }
  return typeof value
}

function shapesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function readBody(source: Request | Response): Promise<unknown> {
  const contentType = source.headers.get("content-type") ?? ""
  const clone = source.clone()
  const text = await clone.text()
  if (text === "") return undefined
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  return text
}

/** The request body as captured: parsed JSON when the request said so, its text otherwise. */
async function readRequestBody(
  request: Request,
): Promise<{ readonly body: unknown; readonly text: boolean } | undefined> {
  const text = await request.clone().text()
  if (text === "") return undefined
  if ((request.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      return { body: JSON.parse(text), text: false }
    } catch {}
  }
  return { body: text, text: true }
}

function samePairs(
  a: readonly (readonly [string, string])[],
  b: readonly (readonly [string, string])[],
): boolean {
  return (
    a.length === b.length && a.every(([key, value], i) => b[i]?.[0] === key && b[i]?.[1] === value)
  )
}

function pickHeaders(
  headers: Headers,
  allow: readonly string[],
): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  const allowed = new Set(allow.map((name) => name.toLowerCase()))
  for (const [key, value] of headers.entries()) {
    if (allowed.has(key.toLowerCase())) out[key.toLowerCase()] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Build a capsule from a real `Request`+`Response`, or from plain captured fields. */
export async function captureIncident(
  request: Request | CapturedRequestInput,
  response: Response | { status: number; body?: unknown },
  options: CaptureIncidentOptions = {},
): Promise<IncidentCapsule> {
  const allow = options.headerAllowList ?? DEFAULT_HEADER_ALLOW
  const req: {
    method: string
    path: string
    query?: Record<string, string>
    queryPairs?: readonly (readonly [string, string])[]
    headers?: Record<string, string>
    body?: unknown
    bodyEncoding?: "text"
  } = { method: "GET", path: "/" }
  if (request instanceof Request) {
    const url = new URL(request.url)
    const pairs = [...url.searchParams.entries()]
    const query = Object.fromEntries(pairs)
    const headers = pickHeaders(request.headers, allow)
    const body = await readRequestBody(request)
    req.method = request.method
    req.path = url.pathname
    if (pairs.length > 0) req.query = query
    // A repeated name, or an order an object cannot hold, is only kept by the pairs.
    if (!samePairs(pairs, Object.entries(query))) req.queryPairs = pairs
    if (headers !== undefined) req.headers = headers
    if (body !== undefined) {
      req.body = body.body
      if (body.text) req.bodyEncoding = "text"
    }
  } else {
    req.method = request.method ?? "GET"
    req.path = request.path
    if (request.query !== undefined) req.query = request.query
    if (request.queryPairs !== undefined) req.queryPairs = request.queryPairs
    if (request.headers !== undefined) req.headers = request.headers
    if (request.body !== undefined) req.body = request.body
    if (request.bodyEncoding !== undefined) req.bodyEncoding = request.bodyEncoding
  }

  let status: number
  let responseBody: unknown
  if (response instanceof Response) {
    status = response.status
    responseBody = await readBody(response)
  } else {
    status = response.status
    responseBody = response.body
  }

  const responseOut: { status: number; bodyShape?: unknown } = { status }
  if (responseBody !== undefined) responseOut.bodyShape = shapeOf(responseBody)
  const capsule: {
    id: string
    capturedAt: string
    request: CapturedRequest
    response: { readonly status: number; readonly bodyShape?: unknown }
    note?: string
  } = {
    id: options.id ?? newId(),
    capturedAt: options.capturedAt ?? new Date().toISOString(),
    request: req,
    response: responseOut,
  }
  if (options.note !== undefined) capsule.note = options.note
  return capsule
}

function buildRequest(capsule: IncidentCapsule, origin: string): Request {
  const url = new URL(capsule.request.path, origin)
  if (capsule.request.queryPairs !== undefined) {
    for (const [key, value] of capsule.request.queryPairs) url.searchParams.append(key, value)
  } else {
    for (const [key, value] of Object.entries(capsule.request.query ?? {})) {
      url.searchParams.set(key, value)
    }
  }
  const headers = new Headers(capsule.request.headers)
  const body = capsule.request.body
  const init: RequestInit = { method: capsule.request.method, headers }
  if (capsule.request.bodyEncoding === "text" && typeof body === "string") {
    init.body = body
  } else if (body !== undefined) {
    if (!headers.has("content-type")) headers.set("content-type", "application/json")
    init.body = JSON.stringify(body)
  }
  return new Request(url.toString(), init)
}

export interface ReplayIncidentOptions {
  readonly origin?: string
  /** Also require the response body SHAPE to match the captured shape (not just status). Default false. */
  readonly assertShape?: boolean
}

/** Replay a captured incident against the current app and report whether it reproduces. */
export async function replayIncident(
  app: AppLike,
  capsule: IncidentCapsule,
  options: ReplayIncidentOptions = {},
): Promise<IncidentReplayResult> {
  const origin = options.origin ?? DEFAULT_ORIGIN
  const response = await app.fetch(buildRequest(capsule, origin))
  const statusMatches = response.status === capsule.response.status

  let shapeMatches: boolean | null = null
  if (options.assertShape === true) {
    const body = await readBody(response)
    shapeMatches = shapesEqual(shapeOf(body), capsule.response.bodyShape ?? undefined)
  }

  return {
    reproduced: statusMatches && shapeMatches !== false,
    status: response.status,
    expectedStatus: capsule.response.status,
    statusMatches,
    shapeMatches,
  }
}

export class IncidentReplayError extends Error {
  readonly result: IncidentReplayResult
  readonly capsuleId: string
  constructor(capsule: IncidentCapsule, result: IncidentReplayResult) {
    const parts = [`expected status ${result.expectedStatus}, got ${result.status}`]
    if (result.shapeMatches === false) parts.push("response shape diverged")
    super(
      `incident ${capsule.id} (${capsule.request.method} ${capsule.request.path}) no longer reproduces: ${parts.join("; ")}`,
    )
    this.name = "IncidentReplayError"
    this.result = result
    this.capsuleId = capsule.id
  }
}

/** Assert a captured incident still reproduces against the current app. Throws {@link IncidentReplayError}. */
export async function assertIncidentReplays(
  app: AppLike,
  capsule: IncidentCapsule,
  options: ReplayIncidentOptions = {},
): Promise<void> {
  const result = await replayIncident(app, capsule, options)
  if (!result.reproduced) throw new IncidentReplayError(capsule, result)
}

const REDACTED = "<redacted>"

/**
 * Redact leaf string values by default (unless the dotted key path is allow-listed). Non-strings and
 * object keys are kept - they carry the structure that makes the fixture reproduce - and the emitted
 * file says so in a review banner. A committed fixture must not leak PII/secrets.
 */
export function redactForEmission(value: unknown, allow: ReadonlySet<string>, path = ""): unknown {
  if (typeof value === "string") return allow.has(path) ? value : REDACTED
  if (Array.isArray(value))
    return value.map((item, i) => redactForEmission(item, allow, `${path}[${i}]`))
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value)) {
      out[key] = redactForEmission(val, allow, path === "" ? key : `${path}.${key}`)
    }
    return out
  }
  return value
}

/** Whether a redacted body still holds request data verbatim: a number, a boolean or an object key. */
function keepsVerbatim(value: unknown): boolean {
  if (typeof value === "number" || typeof value === "boolean") return true
  if (Array.isArray(value)) return value.some(keepsVerbatim)
  if (value !== null && typeof value === "object") return Object.keys(value).length > 0
  return false
}

export interface GenerateRegressionTestOptions {
  /** Import specifier for the app under test. Default `"../src/app"`. */
  readonly importPath?: string
  /** Named export of the app. Default `"app"`. */
  readonly appExport?: string
  /** Also assert the response shape. Default false (status-only is the robust regression signal). */
  readonly assertShape?: boolean
  /** Dotted key paths in the request body whose string values are safe to embed verbatim. */
  readonly allow?: readonly string[]
  /** Query parameter names whose values are safe to embed verbatim. Default none. */
  readonly allowQuery?: readonly string[]
  /** Header names (any case) whose values are safe to embed verbatim. Default `["content-type"]`. */
  readonly allowHeaders?: readonly string[]
  /** Embed the capsule's `note` verbatim. Default false: a note is free text and is redacted. */
  readonly keepNote?: boolean
}

function redactRecord(
  record: Readonly<Record<string, string>> | undefined,
  allowed: ReadonlySet<string>,
  normalize: (name: string) => string,
): Record<string, string> | undefined {
  if (record === undefined) return undefined
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(record)) {
    out[name] = allowed.has(normalize(name)) ? value : REDACTED
  }
  return out
}

/**
 * Emit a committable regression test from a capsule. Body strings, query values, header values (bar
 * `content-type`) and the note are redacted BY DEFAULT with a sanitize banner - replace the
 * `<redacted>` placeholders with safe, reproducing values before you commit. The path is kept
 * verbatim because it selects the route, so the file always asks for it to be reviewed. The test
 * asserts the response contract via {@link assertIncidentReplays}.
 */
export function generateRegressionTest(
  capsule: IncidentCapsule,
  options: GenerateRegressionTestOptions = {},
): string {
  const importPath = options.importPath ?? "../src/app"
  const appExport = options.appExport ?? "app"
  if (!/^[A-Za-z_$][\w$]*$/.test(appExport))
    throw new TypeError(
      `generateRegressionTest: appExport must be an identifier, got ${JSON.stringify(appExport)}`,
    )
  const allow = new Set(options.allow ?? [])
  const allowQuery = new Set(options.allowQuery ?? [])
  const query = redactRecord(capsule.request.query, allowQuery, (n) => n)
  const queryPairs = capsule.request.queryPairs?.map(([name, value]): readonly [string, string] => [
    name,
    allowQuery.has(name) ? value : REDACTED,
  ])
  const headers = redactRecord(
    capsule.request.headers,
    new Set((options.allowHeaders ?? ["content-type"]).map((name) => name.toLowerCase())),
    (name) => name.toLowerCase(),
  )
  const safeRequest: {
    method: string
    path: string
    query?: Record<string, string>
    queryPairs?: readonly (readonly [string, string])[]
    headers?: Record<string, string>
    body?: unknown
    bodyEncoding?: "text"
  } = { ...capsule.request }
  if (query !== undefined) safeRequest.query = query
  if (queryPairs !== undefined) safeRequest.queryPairs = queryPairs
  if (headers !== undefined) safeRequest.headers = headers
  if (capsule.request.body !== undefined) {
    safeRequest.body = redactForEmission(capsule.request.body, allow)
  }
  const emitted: {
    id: string
    capturedAt: string
    request: CapturedRequest
    response: { readonly status: number; readonly bodyShape?: unknown }
    note?: string
  } = {
    ...capsule,
    request: safeRequest,
  }
  if (capsule.note !== undefined && options.keepNote !== true) emitted.note = REDACTED
  const redacted = JSON.stringify(emitted, null, 2).includes(REDACTED)
  const verbatim = keepsVerbatim(safeRequest.body)

  return `// GENERATED by nifra incident → regression.
${redacted ? '// ⚠️  SANITIZE BEFORE COMMITTING: replace every "<redacted>" with a safe, non-PII value that\n//     still reproduces the response. A committed fixture must not carry PII or secrets.\n' : ""}${verbatim ? "// ⚠️  REVIEW BEFORE COMMITTING: numbers, booleans and object keys in the request body are kept\n//     verbatim, since they shape the request. Replace any that carry PII or secrets.\n" : ""}// Review the request path before committing: it is kept verbatim because it selects the route.
// Asserts the response CONTRACT (status${options.assertShape ? " + shape" : ""}) still reproduces.
import { describe, it } from "bun:test"
import { assertIncidentReplays, type IncidentCapsule } from "@nifrajs/testing"
import { ${appExport} } from ${JSON.stringify(importPath)}

const capsule: IncidentCapsule = ${JSON.stringify(emitted, null, 2)}

describe(${JSON.stringify(`regression: ${capsule.request.method} ${capsule.request.path}`)}, () => {
  it(${JSON.stringify(`reproduces status ${capsule.response.status}`)}, async () => {
    await assertIncidentReplays(${appExport}, capsule, { assertShape: ${options.assertShape === true} })
  })
})
`
}
