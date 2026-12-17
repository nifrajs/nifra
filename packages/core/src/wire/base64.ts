import { WireDecodeError } from "./format.ts"

/** Encode a byte view in chunks to bound argument counts. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const CHUNK = 0x8000 // chunk so String.fromCharCode(...) never overflows the call stack
  for (let i = 0; i < bytes.length; i += CHUNK)
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(binary)
}

/** Charge the binary budget before allocating a decoded view. */
export function base64ToBytes(
  base64: unknown,
  index: number,
  reserve: (decodedBytes: number) => void,
): Uint8Array<ArrayBuffer> {
  if (typeof base64 !== "string" || base64.length % 4 !== 0) {
    throw new WireDecodeError(`malformed base64 at ${index}`)
  }
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  reserve((base64.length / 4) * 3 - padding)
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(base64)) {
    throw new WireDecodeError(`malformed base64 at ${index}`)
  }
  let binary: string
  try {
    binary = atob(base64)
  } catch {
    throw new WireDecodeError(`malformed base64 at ${index}`)
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
