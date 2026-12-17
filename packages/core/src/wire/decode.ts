import { isRecord } from "../internal/record.ts"
import { base64ToBytes } from "./base64.ts"
import {
  DEFAULT_WIRE_DECODE_LIMITS,
  decodeLimit,
  defineEnumerableOwn,
  TAG,
  TYPED_ARRAYS,
  type TypedArrayName,
  utf8ByteLength,
  type Wire,
  WireDecodeError,
  type WireDecodeLimits,
} from "./format.ts"

/** Reconstruct the original value from a {@link Wire} form produced by {@link encode}. */
export function decode(wire: Wire, limits: WireDecodeLimits = {}): unknown {
  if (!isRecord(wire) || !Object.hasOwn(wire, "r") || !Array.isArray(wire.n)) {
    throw new WireDecodeError("not a wire value: expected { r, n }")
  }
  const nodes = wire.n
  const maxNodes = decodeLimit(limits.maxNodes, DEFAULT_WIRE_DECODE_LIMITS.maxNodes, "maxNodes")
  const maxDepth = decodeLimit(limits.maxDepth, DEFAULT_WIRE_DECODE_LIMITS.maxDepth, "maxDepth")
  const maxCollectionEntries = decodeLimit(
    limits.maxCollectionEntries,
    DEFAULT_WIRE_DECODE_LIMITS.maxCollectionEntries,
    "maxCollectionEntries",
  )
  const maxDecodedBytes = decodeLimit(
    limits.maxDecodedBytes,
    DEFAULT_WIRE_DECODE_LIMITS.maxDecodedBytes,
    "maxDecodedBytes",
  )
  const maxBigIntDigits = decodeLimit(
    limits.maxBigIntDigits,
    DEFAULT_WIRE_DECODE_LIMITS.maxBigIntDigits,
    "maxBigIntDigits",
  )
  if (nodes.length > maxNodes) throw new WireDecodeError("wire node limit exceeded")
  const built = new Map<number, unknown>()
  let collectionEntries = 0
  let decodedBytes = 0

  const enter = (depth: number): void => {
    if (depth > maxDepth) throw new WireDecodeError("wire depth limit exceeded")
  }
  const chargeEntries = (count: number): void => {
    collectionEntries += count
    if (!Number.isSafeInteger(collectionEntries) || collectionEntries > maxCollectionEntries) {
      throw new WireDecodeError("wire collection entry limit exceeded")
    }
  }
  const chargeBytes = (count: number): void => {
    decodedBytes += count
    if (!Number.isSafeInteger(decodedBytes) || decodedBytes > maxDecodedBytes) {
      throw new WireDecodeError("wire decoded byte limit exceeded")
    }
  }
  const chargeString = (value: string): void =>
    chargeBytes(utf8ByteLength(value, maxDecodedBytes - decodedBytes))

  const inline = (w: unknown, depth: number): unknown => {
    enter(depth)
    if (w === null || typeof w === "boolean") return w
    if (typeof w === "string") {
      chargeString(w)
      return w
    }
    if (typeof w === "number") {
      if (!Number.isFinite(w) || Object.is(w, -0)) {
        throw new WireDecodeError("malformed wire: non-JSON number inline")
      }
      return w
    }
    if (!isRecord(w)) throw new WireDecodeError("malformed wire: invalid inline value")
    const record = w
    const tag = record[TAG]
    if (typeof tag !== "string")
      throw new WireDecodeError("malformed wire: object without a tag inline")
    switch (tag) {
      case "undef":
        return undefined
      case "num": {
        const v = record.v
        if (v === "-0") return -0
        if (v === "NaN") return NaN
        if (v === "Infinity") return Infinity
        if (v === "-Infinity") return -Infinity
        throw new WireDecodeError(`malformed num token: ${String(v)}`)
      }
      case "bigint": {
        if (typeof record.v !== "string" || !/^-?(?:0|[1-9][0-9]*)$/u.test(record.v)) {
          throw new WireDecodeError("malformed bigint token")
        }
        if (record.v.length - (record.v.charCodeAt(0) === 45 ? 1 : 0) > maxBigIntDigits) {
          throw new WireDecodeError("wire bigint digit limit exceeded")
        }
        chargeString(record.v)
        return BigInt(record.v)
      }
      case "ref":
        return resolve(record.i, depth)
      default:
        throw new WireDecodeError(`unexpected inline tag: ${tag}`)
    }
  }

  const resolve = (raw: unknown, depth: number): unknown => {
    enter(depth)
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw >= nodes.length) {
      throw new WireDecodeError(`ref out of range: ${String(raw)}`)
    }
    const index = raw
    const cached = built.get(index)
    if (cached !== undefined || built.has(index)) return cached

    const node = nodes[index]
    if (!isRecord(node)) throw new WireDecodeError(`malformed node at ${index}`)
    const record = node
    const tag = record[TAG]

    switch (tag) {
      case "obj": {
        if (!isRecord(record.v)) throw new WireDecodeError(`malformed obj node at ${index}`)
        const out: Record<string, unknown> = {}
        built.set(index, out) // publish the shell first so cycles resolve to it
        const src = record.v
        const keys = Object.keys(src)
        chargeEntries(keys.length)
        for (const key of keys) {
          chargeString(key)
          defineEnumerableOwn(out, key, inline(src[key], depth + 1))
        }
        return out
      }
      case "arr": {
        if (!Array.isArray(record.v)) throw new WireDecodeError(`malformed arr node at ${index}`)
        const out: unknown[] = []
        built.set(index, out)
        chargeEntries(record.v.length)
        for (const item of record.v) out.push(inline(item, depth + 1))
        return out
      }
      case "map": {
        if (!Array.isArray(record.v)) throw new WireDecodeError(`malformed map node at ${index}`)
        const out = new Map<unknown, unknown>()
        built.set(index, out)
        chargeEntries(record.v.length)
        for (const entry of record.v) {
          if (!Array.isArray(entry) || entry.length !== 2) {
            throw new WireDecodeError(`malformed map entry at ${index}`)
          }
          out.set(inline(entry[0], depth + 1), inline(entry[1], depth + 1))
        }
        return out
      }
      case "set": {
        if (!Array.isArray(record.v)) throw new WireDecodeError(`malformed set node at ${index}`)
        const out = new Set<unknown>()
        built.set(index, out)
        chargeEntries(record.v.length)
        for (const item of record.v) out.add(inline(item, depth + 1))
        return out
      }
      case "date": {
        if (record.v !== null && typeof record.v !== "string") {
          throw new WireDecodeError(`malformed date node at ${index}`)
        }
        if (record.v !== null) chargeString(record.v)
        const out = record.v === null ? new Date(NaN) : new Date(record.v)
        if (record.v !== null && (Number.isNaN(out.getTime()) || out.toISOString() !== record.v)) {
          throw new WireDecodeError(`malformed date node at ${index}`)
        }
        built.set(index, out)
        return out
      }
      case "regexp": {
        if (
          !Array.isArray(record.v) ||
          record.v.length !== 2 ||
          typeof record.v[0] !== "string" ||
          typeof record.v[1] !== "string"
        ) {
          throw new WireDecodeError(`malformed regexp node at ${index}`)
        }
        chargeString(record.v[0])
        chargeString(record.v[1])
        let out: RegExp
        try {
          out = new RegExp(record.v[0], record.v[1])
        } catch {
          throw new WireDecodeError(`malformed regexp node at ${index}`)
        }
        built.set(index, out)
        return out
      }
      case "url": {
        if (typeof record.v !== "string") {
          throw new WireDecodeError(`malformed url node at ${index}`)
        }
        chargeString(record.v)
        let out: URL
        try {
          out = new URL(record.v)
        } catch {
          throw new WireDecodeError(`malformed url node at ${index}`)
        }
        built.set(index, out)
        return out
      }
      case "buf": {
        const out = base64ToBytes(record.v, index, chargeBytes).buffer
        built.set(index, out)
        return out
      }
      case "dv": {
        const out = new DataView(base64ToBytes(record.v, index, chargeBytes).buffer)
        built.set(index, out)
        return out
      }
      case "ta": {
        const kind = record.k
        if (typeof kind !== "string" || !(kind in TYPED_ARRAYS)) {
          throw new WireDecodeError(`unknown typed array: ${String(kind)}`)
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The discriminator passed the constructor table membership check.
        const Ctor = TYPED_ARRAYS[kind as TypedArrayName]
        const bytes = base64ToBytes(record.v, index, chargeBytes)
        if (bytes.byteLength % Ctor.BYTES_PER_ELEMENT !== 0) {
          throw new WireDecodeError(`misaligned bytes for ${kind}`)
        }

        const out = new Ctor(bytes.buffer, 0, bytes.byteLength / Ctor.BYTES_PER_ELEMENT)
        built.set(index, out)
        return out
      }
      default:
        throw new WireDecodeError(`unknown wire tag: ${String(tag)}`)
    }
  }

  return inline(wire.r, 0)
}
