import { crc32 } from "node:zlib"

/** The body middleware's "work", shared by every row and by the check that verifies it. Native and
 * fed a string or bytes alike, so a row is not charged for which of the two its framework hands
 * over: a JavaScript loop cost about three times as much over a string as over bytes. */
export function hash(body: string | Uint8Array): string {
  return crc32(body).toString(16)
}
