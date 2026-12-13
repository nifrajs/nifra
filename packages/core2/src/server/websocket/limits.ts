/** Bun, Node, Deno and workerd from about 2026 expose `Buffer`, whose native `byteLength` sizes text
 * without copying it; a Worker on an older compatibility date has none. */
const UTF8_BUFFER: { byteLength(text: string): number } | undefined = Reflect.get(
  globalThis,
  "Buffer",
)

/** Whether a message is over `cap` UTF-8 bytes, without copying a text one: each UTF-16 unit takes
 * 1-3 bytes (a surrogate pair 4 for its 2, a lone surrogate the 3 of U+FFFD), so only a length
 * between those bounds is counted. */
export function exceedsPayloadCap(
  message: string | ArrayBuffer | Uint8Array,
  cap: number,
): boolean {
  if (typeof message !== "string") return message.byteLength > cap
  const units = message.length
  if (units > cap) return true
  if (units * 3 <= cap) return false
  if (UTF8_BUFFER === undefined) return utf8ExceedsCap(message, cap)
  return UTF8_BUFFER.byteLength(message) > cap
}

/** `exceedsPayloadCap`'s count where the runtime has no `Buffer`, one UTF-16 unit at a time. */
export function utf8ExceedsCap(message: string, cap: number): boolean {
  const units = message.length
  let bytes = 0
  for (let i = 0; i < units; i++) {
    const unit = message.charCodeAt(i)
    if (unit >= 0xd800 && unit <= 0xdbff && (message.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3
    if (bytes > cap) return true
  }
  return false
}

/**
 * Refuse a close RFC 6455 forbids before the runtime sees it: a code outside 1000-1003, 1007-1014 and
 * 3000-4999, a reason over 123 UTF-8 bytes, or a reason without a code. Runtimes disagreed on such a
 * close - Bun and Deno sent it, Node's `ws` threw after marking the socket closing, which left it
 * half-open, and workerd threw - so every adapter throws this `RangeError` first and the socket stays
 * open.
 */
export function assertCloseArgs(code: number | undefined, reason: string | undefined): void {
  if (code === undefined) {
    if (reason !== undefined && reason !== "")
      throw new RangeError("ws.close(): a reason needs a code")
    return
  }
  if (
    !Number.isInteger(code) ||
    !(
      (code >= 1000 && code <= 1003) ||
      (code >= 1007 && code <= 1014) ||
      (code >= 3000 && code <= 4999)
    )
  )
    throw new RangeError(
      `ws.close(): ${code} is not a code a server may send (1000-1003, 1007-1014, 3000-4999)`,
    )
  if (reason !== undefined && exceedsPayloadCap(reason, 123))
    throw new RangeError("ws.close(): the reason is over 123 UTF-8 bytes")
}
