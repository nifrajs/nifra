import { residentBodyText } from "@nifrajs/kit/server/resident-body-text"
import { DEFAULT_MAX_BYTES, TransportCodecError, type TransportDecodeOptions } from "./contract.ts"

/** Resolve the transport limit and reject invalid budgets. */
export function maxBytesOf(options: TransportDecodeOptions): number {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new RangeError("transport maxBytes must be a non-negative safe integer")
  return maxBytes
}

const BYTE_ENCODER = new TextEncoder()

function byteLength(text: string): number {
  return BYTE_ENCODER.encode(text).byteLength
}

/** Enforce the transport byte cap on already-read text - the same limit (and the same error) the streaming reader applies during a bounded read. */
export function assertTransportTextBounded(text: string, options: TransportDecodeOptions): void {
  const maxBytes = maxBytesOf(options)
  // Fast accept: UTF-8 emits at most 3 bytes per UTF-16 code unit, so `length * 3` bounds the
  // encoded size from above - a body comfortably under the cap (the overwhelmingly common case
  // against the 16 MB default) never pays a full re-encode just to prove it fits. Only a string
  // within 3x of the cap needs the exact count.
  if (text.length * 3 <= maxBytes) return
  if (byteLength(text) > maxBytes) {
    throw new TransportCodecError("transport payload exceeds maxBytes")
  }
}

/** Check whether the declared byte length already exceeds the budget. */
export function declaredTooLarge(response: Response, maxBytes: number): boolean {
  const declared = response.headers.get("content-length")
  return declared !== null && /^\d+$/u.test(declared) && Number(declared) > maxBytes
}

/** Consume an unread, framework-owned string without converting it through a byte stream. */
export function takeBoundedResidentText(
  response: Response,
  options: TransportDecodeOptions,
): string | undefined {
  const text = residentBodyText.get(response)
  if (text === undefined || response.bodyUsed) return undefined
  const body = response.body
  if (body === null || body.locked) return undefined
  try {
    if (declaredTooLarge(response, maxBytesOf(options))) {
      throw new TransportCodecError("transport payload exceeds maxBytes")
    }
    assertTransportTextBounded(text, options)
    // Match decoding UTF-8 bytes, including the BOM and Web IDL's unpaired-surrogate replacement.
    return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).toWellFormed()
  } finally {
    // Disturb the body exactly once. The stored string is already the entire payload.
    void body.cancel().catch(() => {})
  }
}
