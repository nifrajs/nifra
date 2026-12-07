/**
 * Content-addressing helpers shared by the orchestration module: a SHA-256 hex digest over bytes,
 * and core's canonical JSON so a digest is stable across key order.
 */

import { sha256Hex } from "@nifrajs/utils/hash"

export { canonicalJson } from "@nifrajs/core/canonical-json"
export { sha256Hex }

/** SHA-256 hex of a UTF-8 string. */
export function sha256HexOf(text: string): Promise<string> {
  return sha256Hex(text)
}
