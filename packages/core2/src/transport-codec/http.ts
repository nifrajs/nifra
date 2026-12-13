import { hasResidentBody } from "@nifrajs/kit/mount"
import {
  decodeOrThrow,
  type TransportCodec,
  TransportCodecError,
  type TransportDecodeOptions,
} from "./contract.ts"
import { assertTransportTextBounded, declaredTooLarge, maxBytesOf } from "./limits.ts"
import { defaultTransportCodecs, plainJsonCodec, type TransportCodecRegistry } from "./registry.ts"

/** Encode an HTTP response and declare how clients select the representation. */
export function encodeTransportResponse(
  value: unknown,
  codec: TransportCodec = plainJsonCodec,
  init: ResponseInit = {},
): Response {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Both fetch implementations accept the HeadersInit forms despite different Headers class declarations.
  const headers = new Headers(init.headers as ConstructorParameters<typeof Headers>[0])
  headers.set("content-type", codec.mediaType)
  headers.set("vary", appendVary(headers.get("vary"), "accept"))
  return new Response(codec.encode(value), { ...init, headers })
}

function appendVary(current: string | null, name: string): string {
  if (current === null || current.trim() === "") return name
  const values = current.split(",").map((value) => value.trim().toLowerCase())
  return values.includes(name.toLowerCase()) ? current : `${current}, ${name}`
}

/** Read a response body into memory, refusing to exceed `maxBytes`. */
export async function readBoundedBytes(
  response: Response,
  options: TransportDecodeOptions,
): Promise<Uint8Array> {
  const maxBytes = maxBytesOf(options)
  if (declaredTooLarge(response, maxBytes)) {
    // Refused unread, the body would otherwise hold its connection open until the sender gives up.
    response.body?.cancel().catch(() => {})
    throw new TransportCodecError("transport payload exceeds maxBytes")
  }
  if (response.body === null) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (!Number.isSafeInteger(total) || total > maxBytes) {
        // Not awaited: a cancel on a teed body settles only once its other branch is consumed too.
        reader.cancel().catch(() => {})
        throw new TransportCodecError("transport payload exceeds maxBytes")
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  // A framework-owned body cannot have a producer still holding and mutating its single chunk.
  const first = chunks[0]
  if (first !== undefined && chunks.length === 1 && hasResidentBody(response)) return first
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

// Shared decoder: `TextDecoder.decode` on a whole buffer is stateless, so one instance serves every
// call (constructing one costs ~115ns - it was previously built per response).
const FATAL_UTF8 = new TextDecoder("utf-8", { fatal: true })

async function readBoundedText(
  response: Response,
  options: TransportDecodeOptions,
): Promise<string> {
  const bytes = await readBoundedBytes(response, options)
  return decodeOrThrow(() => FATAL_UTF8.decode(bytes), "transport payload is not valid UTF-8")
}

/** Decode an ALREADY-READ transport body. */
export function decodeTransportText(
  text: string,
  contentType: string | null,
  registry: TransportCodecRegistry = defaultTransportCodecs,
  options: TransportDecodeOptions = {},
): unknown {
  assertTransportTextBounded(text, options)
  if (text === "") return undefined
  const codec = registry.forContentType(contentType)
  return decodeOrThrow(
    () => codec.decode(text),
    `malformed transport body for codec ${codec.id}@${codec.version}`,
  )
}

/** Decode an HTTP response under the selected byte budget. */
export async function decodeTransportResponse(
  response: Response,
  registry: TransportCodecRegistry = defaultTransportCodecs,
  options: TransportDecodeOptions = {},
): Promise<unknown> {
  const codec = registry.forContentType(response.headers.get("content-type"))
  const text = await readBoundedText(response, options)
  if (text === "") return undefined
  return decodeOrThrow(
    () => codec.decode(text),
    `malformed transport body for codec ${codec.id}@${codec.version}`,
  )
}
