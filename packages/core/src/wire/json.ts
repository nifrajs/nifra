import { decode } from "./decode.ts"
import { encode } from "./encode.ts"
import type { WireDecodeLimits } from "./format.ts"

/** `encode` + `JSON.stringify` in one call - the rich-type equivalent of `JSON.stringify`. */
export function stringify(value: unknown): string {
  return JSON.stringify(encode(value))
}

/** `JSON.parse` + `decode` in one call - the rich-type equivalent of `JSON.parse`. */
export function parse(text: string, limits: WireDecodeLimits = {}): unknown {
  return decode(JSON.parse(text), limits)
}
