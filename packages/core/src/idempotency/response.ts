import {
  DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES,
  IDEMPOTENT_REPLAY_HEADER,
  replaySafeHeaders,
  type StoredResponse,
} from "./contract.ts"

const BASE64_CHUNK = 0x8000

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function base64DecodedLength(value: string): number {
  if (value === "") return 0
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new TypeError("idempotency: corrupt stored response body")
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0
  return (value.length / 4) * 3 - padding
}

/** The stored response cannot fit the configured replay budget. */
export class IdempotencyResponseTooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`idempotency response exceeds the ${maxBytes}-byte storage bound`)
    this.name = "IdempotencyResponseTooLargeError"
  }
}

/** Clone and buffer a response body without exceeding the storage bound. */
async function boundedResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const body = response.body
  if (body === null) return new Uint8Array()
  const contentLength = response.headers.get("content-length")
  if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    // Replaced by a terminal error, never read: a streaming producer would otherwise stay open.
    void Promise.allSettled([body.cancel()])
    throw new IdempotencyResponseTooLargeError(maxBytes)
  }
  const cloneBody = response.clone().body
  if (cloneBody === null) return new Uint8Array()
  const reader = cloneBody.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        // `Response.clone()` tees the body. Cancelling only the clone branch leaves the live branch
        // unread, so a streaming producer can keep the tee pending forever. This path stores no
        // response and the caller will replace it with a terminal error, so cancel both branches.
        const liveBody = response.body
        // Do not await tee cancellation: either branch can remain pending until the other branch is
        // consumed, but the size error is already definitive and must reach the caller promptly.
        const cancellations = [reader.cancel()]
        if (liveBody !== null) cancellations.push(liveBody.cancel())
        void Promise.allSettled(cancellations)
        throw new IdempotencyResponseTooLargeError(maxBytes)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Buffer a response into a storable form. */
export async function serializeResponse(
  response: Response,
  options: { readonly maxBytes?: number } = {},
): Promise<StoredResponse> {
  const maxBytes = options.maxBytes ?? DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("idempotency: max response bytes must be a non-negative integer")
  }
  const bytes = await boundedResponseBytes(response, maxBytes)
  return {
    status: response.status,
    headers: replaySafeHeaders(response.headers),
    body: bytes.length > 0 ? bytesToBase64(bytes) : "",
  }
}

/**
 * Rebuild a live response from storage, stamping the replay marker header. Unless a bound is
 * supplied, stored bodies larger than {@link DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES} are rejected.
 */
export function responseFromStored(
  stored: StoredResponse,
  options: { readonly maxBytes?: number } = {},
): Response {
  if (!Number.isInteger(stored.status) || stored.status < 200 || stored.status > 599) {
    throw new TypeError("idempotency: corrupt stored response status")
  }
  const decodedLength = base64DecodedLength(stored.body)
  const maxBytes = options.maxBytes ?? DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("idempotency: max response bytes must be a non-negative safe integer")
  }
  if (decodedLength > maxBytes) {
    throw new IdempotencyResponseTooLargeError(maxBytes)
  }
  const headers = new Headers(
    replaySafeHeaders(stored.headers).map(([key, value]): [string, string] => [key, value]),
  )
  headers.set(IDEMPOTENT_REPLAY_HEADER, "1")
  const body = stored.body === "" ? null : base64ToBytes(stored.body)
  return new Response(body, { status: stored.status, headers })
}
