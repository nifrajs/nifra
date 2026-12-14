import { readBoundedBytes, UNLIMITED_BODY_BYTES } from "@nifrajs/kit/server/body"
import { jsonError, urlPartsOf } from "@nifrajs/kit/server/http"
import { CONTEXT_REQUEST, preDecodedBody } from "@nifrajs/kit/server/runtime-core"
import {
  canonicalizeIdempotencyBody,
  computeIdempotencyFingerprint,
  IdempotencyResponseTooLargeError,
  responseFromStored,
  serializeResponse,
  validIdempotencyKey,
  validIdempotencyNamespace,
} from "../../idempotency.ts"
import {
  beginRequestEffectTracking,
  requestEffectEvidence,
  requestIsSafeToRetry,
} from "../../internal/effect-execution.ts"
import type { InternalHandler, RouteEntry } from "../../internal/route-execution.ts"
import type { IdempotencyResume } from "../../internal/route-program/runtime.ts"
import type { RawContext } from "../request-types.ts"
import { gateCopy, HANDLER_ENTERED, PREPARED, releaseGateHalf } from "./request.ts"

/** Statuses that say the request was not carried out (RFC 9110). A handler answering with one, with no
 * owned effect begun, releases its key, so a refused caller cannot hold a store entry for the TTL. */
const REFUSALS = new Set([401, 403, 408, 409, 425, 429])

/** The gate proper; {@link IdempotencyRuntime.gate} hands its own failures to the route's boundary. */
export async function admit(
  entry: RouteEntry,
  ctx: RawContext,
  wrapResponse: (response: Response) => Response,
  resume: IdempotencyResume<Response>,
): Promise<Response> {
  const config = entry.idempotent
  const req = ctx[CONTEXT_REQUEST]
  const prepared = PREPARED.get(req)
  if (config === undefined || prepared === undefined)
    throw new Error("idempotency: the route ran on an unprepared request")
  if (prepared.failure !== undefined) throw prepared.failure.error
  const maxBodyBytes = entry.bodyLimit ?? UNLIMITED_BODY_BYTES
  const key = req.headers.get(config.headerName)
  if (key === null || !validIdempotencyKey(key)) {
    return wrapResponse(jsonError(400, "idempotency_key_required"))
  }
  const namespace =
    typeof config.namespace === "function"
      ? await config.namespace(
          { method: req.method, url: req.url, headers: req.headers },
          prepared.platform,
        )
      : config.namespace
  if (!validIdempotencyNamespace(namespace)) {
    return wrapResponse(jsonError(500, "idempotency_namespace_invalid"))
  }
  // A codec-decoded body reached the route as a stand-in: fingerprint what the caller sent.
  const decoded = preDecodedBody(req)
  let bytes: Uint8Array
  let contentType: string
  if (decoded !== undefined) {
    releaseGateHalf(prepared.body)
    if (decoded.byteLength > maxBodyBytes) return wrapResponse(jsonError(413, "payload_too_large"))
    bytes = decoded.encoded
    contentType = decoded.contentType
  } else {
    const read = await readBoundedBytes(gateCopy(req, prepared.body), maxBodyBytes)
    if (!read.ok) {
      return wrapResponse(
        jsonError(read.status, read.status === 413 ? "payload_too_large" : "bad_request"),
      )
    }
    bytes = read.bytes
    contentType = req.headers.get("content-type") ?? ""
  }
  // Past the deadline the kernel has already answered; claim nothing for a request it abandoned.
  if (ctx.signal.aborted) return wrapResponse(jsonError(503, "request_timeout"))
  const url = urlPartsOf(req.url)
  const fingerprint = await computeIdempotencyFingerprint(
    req.method,
    `${url.pathname}${url.search}`,
    canonicalizeIdempotencyBody(bytes, contentType),
    contentType,
  )

  const pendingTtlMs = config.pendingTtlMs
  const begin = await config.store.begin({
    namespace,
    key,
    fingerprint,
    ttlMs: config.ttlMs,
    pendingTtlMs,
  })
  if (begin.state === "mismatch") return wrapResponse(jsonError(409, "idempotency_key_reused"))
  if (begin.state === "in-flight") {
    return wrapResponse(jsonError(409, "idempotency_in_progress", { "Retry-After": "1" }))
  }
  if (begin.state === "capacity") {
    return wrapResponse(jsonError(503, "idempotency_store_capacity", { "Retry-After": "1" }))
  }
  if (ctx.signal.aborted) {
    if (begin.state === "new") {
      await config.store.abandon({ namespace, key, reservation: begin.reservation })
    }
    return wrapResponse(jsonError(503, "request_timeout"))
  }
  beginRequestEffectTracking(req)
  if (begin.state === "replay") {
    const replay = replayEntry(
      entry,
      responseFromStored(begin.response, { maxBytes: config.maxResponseBytes }),
    )
    return await resume(replay, replay.program)
  }
  const reservation = begin.reservation
  let heartbeat: ReturnType<typeof setInterval> | undefined
  if (pendingTtlMs !== undefined) {
    // Renew the lease while the handler runs: only a process that died stops renewing, so its
    // key frees after the lease rather than the replay TTL.
    heartbeat = setInterval(() => {
      // A failed renewal only lets the lease lapse, which completion then reports.
      Promise.resolve()
        .then(() => config.store.renew?.({ namespace, key, reservation, ttlMs: pendingTtlMs }))
        .catch(() => undefined)
    }, pendingTtlMs / 3)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Numeric browser timers omit the optional Node and Bun unref method.
    ;(heartbeat as { unref?: () => void }).unref?.()
  }
  try {
    // The handler threw, or its response body failed while being captured: no response to store.
    const settleThrown = async (err: unknown): Promise<Response> => {
      if (!requestEffectEvidence(req).began) {
        // The request-local boundary proves no owned effect started, so this is the one safe case
        // where releasing the key cannot duplicate an effect.
        await config.store.abandon({ namespace, key, reservation })
        throw err
      }
      // A committed or ambiguous effect must never be repeated. Persist a payload-free terminal
      // response even though the normal handler lifecycle escaped without producing one.
      const terminal = new Response(null, { status: 500 })
      const completed = await config.store.complete({
        namespace,
        key,
        reservation,
        response: await serializeResponse(terminal, { maxBytes: config.maxResponseBytes }),
      })
      if (!completed) {
        return wrapResponse(jsonError(503, "idempotency_reservation_lost", { "Retry-After": "1" }))
      }
      return wrapResponse(terminal)
    }
    let response: Response
    try {
      response = await resume(pastGate(entry), entry.program)
    } catch (err) {
      return await settleThrown(err)
    }
    if (!HANDLER_ENTERED.has(req) && !requestEffectEvidence(req).began) {
      // Rejected before the handler ran: no execution began, so there is nothing a retry could
      // duplicate and no result is saved - storing every rejection would let callers who never
      // pass auth fill the store and lock everyone else out.
      const abandoned = await config.store.abandon({ namespace, key, reservation })
      if (!abandoned) {
        return wrapResponse(jsonError(503, "idempotency_reservation_lost", { "Retry-After": "1" }))
      }
      return wrapResponse(response)
    }
    if (
      (REFUSALS.has(response.status) || (response.status >= 500 && requestIsSafeToRetry(req))) &&
      !requestEffectEvidence(req).began
    ) {
      const abandoned = await config.store.abandon({ namespace, key, reservation })
      if (!abandoned) {
        return wrapResponse(jsonError(503, "idempotency_reservation_lost", { "Retry-After": "1" }))
      }
      return wrapResponse(response)
    }
    // Once the handler ran, every other concrete response is terminal for this key. A non-2xx may
    // follow an already-committed external effect; abandoning it would let a retry duplicate it.
    let storedResponse: Awaited<ReturnType<typeof serializeResponse>>
    try {
      storedResponse = await serializeResponse(response, { maxBytes: config.maxResponseBytes })
    } catch (error) {
      if (!(error instanceof IdempotencyResponseTooLargeError)) return await settleThrown(error)
      // The effect may already have happened, so never abandon and permit a duplicate execution.
      // Commit a small terminal response under the winning key and return that same response now.
      response = jsonError(507, "idempotency_response_too_large")
      try {
        storedResponse = await serializeResponse(response, {
          maxBytes: config.maxResponseBytes,
        })
      } catch (terminalError) {
        if (!(terminalError instanceof IdempotencyResponseTooLargeError)) throw terminalError
        // Even an intentionally tiny bound must remain truthful. An empty 507 preserves terminal
        // status + replay safety without silently storing more bytes than the route permits.
        response = new Response(null, { status: 507 })
        storedResponse = await serializeResponse(response, {
          maxBytes: config.maxResponseBytes,
        })
      }
    }
    const completed = await config.store.complete({
      namespace,
      key,
      reservation,
      response: storedResponse,
    })
    if (!completed) {
      return wrapResponse(jsonError(503, "idempotency_reservation_lost", { "Retry-After": "1" }))
    }
    return wrapResponse(response)
  } finally {
    clearInterval(heartbeat)
  }
}

const PAST_GATE = new WeakMap<RouteEntry, RouteEntry>()

function pastGate(entry: RouteEntry): RouteEntry {
  let past = PAST_GATE.get(entry)
  if (past === undefined) {
    past = { ...entry, idempotent: undefined }
    PAST_GATE.set(entry, past)
  }
  return past
}

function replayEntry(entry: unknown, response: Response): RouteEntry {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the kernel supplies its matched RouteEntry through this internal opaque install seam.
  const route = entry as RouteEntry
  const handler: InternalHandler = () => response
  return {
    ...route,
    handler,
    idempotent: undefined,
    responseContract: undefined,
    program: { ...route.program, handler, afterHandle: [] },
  }
}
